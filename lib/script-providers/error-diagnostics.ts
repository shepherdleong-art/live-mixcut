import type { ProviderExecutionScope } from './types.ts';

export const providerErrorCategories = [
  'provider_unavailable',
  'company_gateway_rejected',
  'rate_limited',
  'quota_exceeded',
  'timeout',
  'server_error',
  'network_error',
  'auth_failed',
  'content_rejected',
  'model_not_found',
  'context_length_exceeded',
  'image_limit_exceeded',
  'image_input_failed',
  'unsupported_parameter',
  'reasoning_only',
  'output_truncated',
  'empty_response',
  'invalid_json',
  'cancelled',
  'unknown',
] as const;

export type ProviderErrorCategory = typeof providerErrorCategories[number];

const RETRYABLE_CATEGORIES = new Set<ProviderErrorCategory>([
  'company_gateway_rejected',
  'rate_limited',
  'timeout',
  'server_error',
  'network_error',
  'empty_response',
  'invalid_json',
]);

export function isRetryableProviderErrorCategory(category: ProviderErrorCategory): boolean {
  return RETRYABLE_CATEGORIES.has(category);
}

export class ProviderDiagnosticError extends Error {
  readonly category: ProviderErrorCategory;
  readonly retryable: boolean;
  readonly httpStatus: number | null;
  readonly ambiguousCompany400: boolean;

  constructor(category: ProviderErrorCategory, message: string, httpStatus: number | null = null, ambiguousCompany400 = false) {
    super(message);
    this.name = 'ProviderDiagnosticError';
    this.category = category;
    this.retryable = isRetryableProviderErrorCategory(category);
    this.httpStatus = httpStatus;
    this.ambiguousCompany400 = ambiguousCompany400;
  }
}

export function isProviderDiagnosticError(value: unknown): value is ProviderDiagnosticError {
  return value instanceof ProviderDiagnosticError;
}

interface ErrorSignals {
  message: string;
  code: string;
  type: string;
  status: string;
  param: string;
}

type StringField = string | number | null | undefined;

function stringField(value: StringField): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function readErrorSignals(body: string): ErrorSignals {
  const signals: ErrorSignals = { message: '', code: '', type: '', status: '', param: '' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    if (!/^\s*</.test(body)) signals.message = body;
    return signals;
  }
  if (parsed === 400001 || parsed === '400001') signals.code = '400001';
  if (typeof parsed === 'string') signals.message = parsed;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return signals;
  const root = parsed as Record<string, unknown>;
  const nested = root.error && typeof root.error === 'object' && !Array.isArray(root.error)
    ? root.error as Record<string, unknown>
    : root;
  signals.message = stringField(nested.message as StringField) || stringField(root.message as StringField)
    || (typeof root.error === 'string' ? root.error : '');
  signals.code = stringField(nested.code as StringField) || stringField(root.code as StringField);
  signals.type = stringField(nested.type as StringField) || stringField(root.type as StringField);
  signals.status = stringField(nested.status as StringField) || stringField(root.status as StringField);
  signals.param = stringField(nested.param as StringField) || stringField(root.param as StringField);
  return signals;
}

function hasCompanyGatewaySignal(signals: ErrorSignals): boolean {
  return signals.code === '400001' || /request parameters are malformed/i.test(signals.message);
}

function hasParameterSignal(signals: ErrorSignals): boolean {
  return ['unsupported_parameter', 'unsupported_value', 'invalid_parameter', 'invalid_value'].includes(signals.code.toLowerCase())
    || Boolean(signals.param)
    || /unsupported (?:parameter|value)|does not support|not supported|invalid (?:parameter|value)|unknown (?:parameter|field)|unrecognized (?:parameter|field)/i.test(signals.message);
}

function classifyErrorSignals(signals: ErrorSignals, status: number | null,
  executionScope?: ProviderExecutionScope): ProviderErrorCategory {
  const message = signals.message;
  const code = signals.code.toLowerCase();
  const type = signals.type.toLowerCase();
  const providerStatus = signals.status.toLowerCase();

  if (['insufficient_quota', 'quota_exceeded', 'billing_hard_limit_reached'].includes(code)
    || type === 'billing_error' || status === 402) return 'quota_exceeded';
  if (['rate_limit_exceeded', 'rate_limit_error', 'too_many_requests'].includes(code)) return 'rate_limited';
  if (status === 451) return 'content_rejected';
  if (code === 'context_length_exceeded' || code === 'model_context_window_exceeded'
    || /maximum context length|context[_ ](?:length|window).*(?:exceed|too long)|too many tokens|prompt is too long|input is too long/i.test(message)) {
    return 'context_length_exceeded';
  }
  if (/\bToo many images in request:/i.test(message)) return 'image_limit_exceeded';
  if (['invalid_image_url', 'image_parse_error', 'invalid_image', 'image_too_large'].includes(code)
    || /(?:error|failed|unable|timeout|timed out).{0,80}(?:download|fetch|read|access).{0,40}image|(?:download|fetch).{0,40}image.{0,40}(?:failed|timeout|timed out)|invalid image(?: url)?|image.{0,30}(?:too large|unsupported format)/i.test(message)) {
    return 'image_input_failed';
  }
  if (/insufficient[_ ]quota|quota.{0,30}exceeded|insufficient balance|exceeded your current quota|billing.{0,30}(?:limit|quota)/i.test(message)) {
    return 'quota_exceeded';
  }
  if (['rate_limit_error', 'resource_exhausted'].includes(type)
    || /rate[_ ]limit|too many requests|concurrency.{0,30}(?:limit|exceed)|resource exhausted/i.test(message)) {
    return 'rate_limited';
  }
  if (['content_policy_violation', 'content_filter', 'content_filter_error'].includes(code)
    || ['content_filter', 'safety'].includes(type)
    || /content[_ ]policy[_ ]violation|content.{0,30}(?:blocked|rejected).{0,30}(?:safety|policy)|safety system|flagged by safety/i.test(message)) {
    return 'content_rejected';
  }
  if (['model_not_found', 'model_not_found_error'].includes(code)
    || type === 'not_found_error'
    || /model.{0,60}(?:does not exist|not found)|no available (?:channel|deployment)/i.test(message)) {
    return 'model_not_found';
  }
  if (hasParameterSignal(signals)) return 'unsupported_parameter';
  if (['invalid_api_key', 'authentication_error', 'permission_error', 'unauthenticated', 'permission_denied'].includes(code)
    || ['authentication_error', 'permission_error'].includes(type)
    || providerStatus === 'unauthenticated' || providerStatus === 'permission_denied'
    || /invalid api key|incorrect api key|authentication failed|unauthorized|permission denied/i.test(message)) {
    return 'auth_failed';
  }
  if (/timeout|timed out/i.test(message)) return 'timeout';
  if (status === 429) return 'rate_limited';
  if (status === 401 || status === 403) return 'auth_failed';
  if (status === 404) return 'model_not_found';
  if (status === 408 || status === 504) return 'timeout';
  if (status !== null && status >= 500) return 'server_error';
  if (['server_error', 'internal_server_error', 'overloaded_error', 'api_error'].includes(type)
    || ['server_error', 'internal_server_error', 'service_unavailable'].includes(code)) return 'server_error';
  if (executionScope === 'company' && hasCompanyGatewaySignal(signals)) return 'company_gateway_rejected';
  if (status === 400 || status === 413 || status === 422) return 'unsupported_parameter';
  return 'unknown';
}

function knownParameter(signals: ErrorSignals): string | undefined {
  const known = ['temperature', 'max_tokens', 'max_completion_tokens', 'response_format', 'stream_options', 'stream', 'top_p'];
  return known.find(name => signals.param === name)
    ?? known.find(name => new RegExp(`\\b${name}\\b`, 'i').test(signals.message));
}

function hintForCategory(category: ProviderErrorCategory, signals: ErrorSignals): string {
  switch (category) {
    case 'context_length_exceeded':
      return '上下文长度超限';
    case 'image_limit_exceeded': {
      const limit = /\bToo many images in request:\s*(\d{1,5}),\s*maximum allowed:\s*(\d{1,5})\b/i.exec(signals.message);
      return limit
        ? `单次请求图片超过模型上限（${limit[1]} / ${limit[2]} 张）`
        : '单次请求图片超过模型上限';
    }
    case 'image_input_failed':
      return '图片读取失败或图片格式、大小不受支持';
    case 'quota_exceeded':
      return '上游额度不足';
    case 'rate_limited':
      return '上游限流或并发超限';
    case 'content_rejected':
      return '上游内容审核拒绝';
    case 'model_not_found':
      return '模型不存在或上游没有可用通道';
    case 'unsupported_parameter': {
      const field = knownParameter(signals);
      return field ? `不支持的参数：${field}，或该参数的值无效` : '请求参数或参数值不受支持';
    }
    case 'auth_failed':
      return '上游鉴权失败';
    case 'company_gateway_rejected':
      return '上游网关拒绝请求，可能为通道瞬时异常或参数不被接受（400001）';
    case 'timeout':
      return '上游请求超时';
    case 'server_error':
      return '上游服务暂时不可用';
    default:
      return '上游未提供可安全识别的原因';
  }
}

function messagePrefix(providerName?: string): string {
  const name = providerName?.trim();
  return name ? `${name} ` : '';
}

export interface ProviderErrorBodyInput {
  body: string;
  status?: number | null;
  executionScope?: ProviderExecutionScope;
  providerName?: string;
}

export function createProviderErrorFromBody(input: ProviderErrorBodyInput): ProviderDiagnosticError {
  const status = typeof input.status === 'number' && Number.isInteger(input.status) && input.status > 0
    ? input.status : null;
  const signals = readErrorSignals(input.body);
  const category = classifyErrorSignals(signals, status, input.executionScope);
  // 兼容旧分类，单独标出仅由 400 状态码推断的参数错误，供证据核验有限重试。
  const ambiguousCompany400 = status === 400 && input.executionScope === 'company'
    && category === 'unsupported_parameter' && !hasParameterSignal(signals) && !knownParameter(signals);
  const hint = ambiguousCompany400 ? '上游拒绝请求，未说明具体原因' : hintForCategory(category, signals);
  const statusText = status === null ? '' : `请求失败（HTTP ${status}）：`;
  return new ProviderDiagnosticError(category, `${messagePrefix(input.providerName)}${statusText}${hint}`, status, ambiguousCompany400);
}

export function createProviderHttpError(input: ProviderErrorBodyInput & { status: number }): ProviderDiagnosticError {
  return createProviderErrorFromBody(input);
}

export type ProviderOutputFailure =
  | 'reasoning_only'
  | 'output_truncated'
  | 'empty_response'
  | 'invalid_json';

export interface ProviderOutputErrorInput {
  kind: ProviderOutputFailure;
  providerName?: string;
  reasoningChars?: number;
  maxTokens?: number | null;
  invalidJsonContext?: 'model' | 'stream' | 'response';
}

export function createProviderOutputError(input: ProviderOutputErrorInput): ProviderDiagnosticError {
  const prefix = messagePrefix(input.providerName);
  switch (input.kind) {
    case 'reasoning_only': {
      const count = typeof input.reasoningChars === 'number' && Number.isFinite(input.reasoningChars)
        ? Math.max(0, Math.floor(input.reasoningChars)) : 0;
      if (input.maxTokens === null) {
        return new ProviderDiagnosticError('reasoning_only',
          `${prefix}只返回了推理内容（reasoning_content，${count} 字），正文为空。请尝试分批处理。`);
      }
      return new ProviderDiagnosticError('reasoning_only',
        `${prefix}只返回了推理内容（reasoning_content，${count} 字），正文为空。`
        + '该模型可能无法完成当前请求或需要提高最大输出 Token；请不要把它当空包盲目重试。');
    }
    case 'output_truncated': {
      if (input.maxTokens === null) {
        return new ProviderDiagnosticError('output_truncated', `${prefix}上游截断了模型输出，请尝试分批处理。`);
      }
      const limit = typeof input.maxTokens === 'number' && Number.isFinite(input.maxTokens) && input.maxTokens > 0
        ? `（max_tokens=${Math.floor(input.maxTokens)}）` : '';
      return new ProviderDiagnosticError('output_truncated',
        `${prefix}模型输出达到最大 Token 上限被截断${limit}，请提高最大输出 Token。`);
    }
    case 'empty_response':
      return new ProviderDiagnosticError('empty_response', `${prefix}返回了空响应`);
    case 'invalid_json':
      return new ProviderDiagnosticError('invalid_json', input.invalidJsonContext === 'stream'
        ? `${prefix}返回了无效 SSE JSON`
        : input.invalidJsonContext === 'response'
          ? `${prefix}返回了无效响应 JSON`
          : `${prefix}返回了无效 JSON，请让模型只输出一个完整 JSON 对象后重试。`);
  }
}

export interface ProviderEmptyOutputErrorInput {
  providerName?: string;
  finishReason?: string | null;
  reasoning?: string;
  maxTokens?: number | null;
}

export function isContentFilterFinishReason(finishReason: string | null | undefined): boolean {
  const reason = finishReason?.trim().toLowerCase();
  return reason === 'content_filter' || reason === 'refusal';
}

/**
 * Shared output-stop classifier for adapters that receive an empty body or a
 * terminal finish reason. Finish reasons take priority over a reasoning-only
 * diagnostic so truncated/filtered output keeps its actionable category.
 */
export function createProviderEmptyOutputError(input: ProviderEmptyOutputErrorInput): ProviderDiagnosticError {
  const finishReason = input.finishReason?.trim().toLowerCase() ?? '';
  if (isContentFilterFinishReason(finishReason)) {
    return new ProviderDiagnosticError('content_rejected',
      `${messagePrefix(input.providerName)}上游内容审核拒绝`);
  }
  if (finishReason === 'length' || finishReason === 'max_tokens') {
    return createProviderOutputError({
      kind: 'output_truncated',
      providerName: input.providerName,
      maxTokens: input.maxTokens,
    });
  }
  if (input.reasoning?.trim()) {
    return createProviderOutputError({
      kind: 'reasoning_only',
      providerName: input.providerName,
      reasoningChars: input.reasoning.length,
      maxTokens: input.maxTokens,
    });
  }
  return createProviderOutputError({ kind: 'empty_response', providerName: input.providerName });
}

export interface ProviderErrorNormalizationInput {
  providerName?: string;
}

export function normalizeProviderError(error: unknown,
  input: ProviderErrorNormalizationInput = {}): ProviderDiagnosticError {
  if (isProviderDiagnosticError(error)) return error;
  if (error instanceof Error && error.name === 'AbortError') {
    return new ProviderDiagnosticError('cancelled', '脚本生成已取消');
  }
  if (error instanceof TypeError && /^(fetch failed|terminated|failed to fetch|network error)$/i.test(error.message)) {
    return new ProviderDiagnosticError('network_error', `${messagePrefix(input.providerName)}连接上游服务失败，请检查网络后重试`);
  }
  return new ProviderDiagnosticError('unknown', '上游未提供可安全识别的原因');
}

export interface SafeProviderErrorHintOptions {
  executionScope?: ProviderExecutionScope;
  status?: number | null;
}

/**
 * Provider errors are persisted by callers. Only return locally defined labels;
 * upstream messages, arbitrary codes, URLs and echoed prompts must never escape.
 * A label describes what the upstream reports, not an independently proven cause.
 */
export function safeProviderErrorHint(body: string, options: SafeProviderErrorHintOptions = {}): string {
  const status = typeof options.status === 'number' && Number.isInteger(options.status) && options.status > 0
    ? options.status : null;
  const signals = readErrorSignals(body);
  const category = classifyErrorSignals(signals, status, options.executionScope);
  return hintForCategory(category, signals);
}
