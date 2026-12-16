/**
 * Generic OpenAI-compatible chat completions adapter.
 *
 * Used by Qwen, Kimi, GPT, and optionally Gemini (when GEMINI_API_STYLE=openai-compatible).
 * All providers that speak /v1/chat/completions share this code path.
 */

import type { ProviderConfig, AnalysisInput } from './types';
import { usesGatewayOutputLimit, type ScriptProviderRuntimeConfig } from './config.ts';
import { createScriptProviderRequestControl } from './request-control.ts';
import {
  beginLlmUsageCall,
  finishLlmUsageCall,
  type LlmUsageContext,
} from '../usage-llm.ts';
import { readSseStream } from './sse.ts';
import {
  createProviderErrorFromBody,
  createProviderEmptyOutputError,
  createProviderHttpError,
  createProviderOutputError,
  isContentFilterFinishReason,
} from './error-diagnostics.ts';

const DEFAULT_CHAT_TIMEOUT_MS = 120_000;

/**
 * 只接受默认 temperature 的模型：公司网关推理模型（如 GPT-5-6-Luna-Standard）显式传其他值
 * 会被上游 400 拒绝，固定 temperature=1 功能才正常。已知模型名直接强制；
 * 其他模型首次命中 400 特征错误后记入进程内名单（`${baseUrl}|${model}`），
 * 之后调用同样固定 temperature=1，避免每次都先挨一次 400。
 */
const defaultTemperatureOnlyModels = new Set<string>();

/**
 * 上游明确拒绝 `response_format` 的模型：首次 400 后移除该字段重试一次，
 * 并按 `${baseUrl}|${model}` 记入进程内名单，后续调用首请求就不再发送，
 * 避免每次业务请求都先挨一次 400。与 temperature 降级可级联，各自最多重试一次。
 */
const responseFormatRejectedModels = new Set<string>();

/** 已知只接受默认 temperature 的模型名（前缀匹配，覆盖 GPT-5-6-Luna 各变体）。 */
function isDefaultTemperatureOnlyModel(model: string): boolean {
  return /^GPT-5-6-Luna/i.test(model);
}

/** 400 文本是否在说「temperature 不支持的取值」——只匹配参数名 + 拒绝措辞，避免误重试。 */
function isTemperatureRejection(errText: string): boolean {
  return /temperature/i.test(errText)
    && /does not support|unsupported(?: value| parameter)?|not supported|invalid value/i.test(errText);
}

/** 400 文本是否在说「response_format 不被支持」——同样要求参数名 + 拒绝措辞同时命中。 */
function isResponseFormatRejection(errText: string): boolean {
  return /response[\s_-]?format|json_object|json mode/i.test(errText)
    && /does not support|unsupported|not supported|invalid|unrecognized|unknown|not permitted|not allowed/i.test(errText);
}

// ── Low-level chat completion ──

export interface ChatImagePart {
  mimeType: string;
  /** 直连供应商：base64 内联。与 imageUrl 至少提供一个。 */
  imageBase64?: string;
  /** 公司供应商：受控媒体传输产出的预签名 URL（见 lib/cos-media.ts）。 */
  imageUrl?: string;
  /** 紧贴在这张图前面的一段文字，例如「图3（0.50 秒）」；一次给几十张图时，模型靠它对上编号。 */
  label?: string;
}

/** 有 label 的图前面先放一段文字；没有就只放图。 */
export function withImageLabels<T>(images: readonly ChatImagePart[], label: (text: string) => T, image: (part: ChatImagePart) => T): T[] {
  return images.flatMap(part => (part.label ? [label(part.label), image(part)] : [image(part)]));
}

/** 公司供应商走 URL 传输；直连供应商内联 base64 data URL。 */
export function resolveImageUrl(image: ChatImagePart): string {
  if (image.imageUrl) return image.imageUrl;
  if (image.imageBase64) return `data:${image.mimeType};base64,${image.imageBase64}`;
  throw new Error('图片输入缺少可用内容（imageBase64 / imageUrl 均为空）');
}

export interface ChatOptions {
  systemPrompt: string;
  userPrompt: string;
  temperature?: number;
  maxTokens?: number;
  responseFormat?: 'json_object' | 'text';
  timeoutMs?: number;
  signal?: AbortSignal;
  /** 显式启用 SSE 流式；未设置时若提供 delta 回调也会自动启用。 */
  stream?: boolean;
  /** 回调累积正文全文，不是增量。 */
  onTextDelta?: (accumulated: string) => void;
  /** 回调累积推理全文，不是增量。 */
  onReasoningDelta?: (accumulated: string) => void;
  /** Additive response identity for callers that must prove the configured model was used. */
  onResponseMetadata?: (metadata: ChatResponseMetadata) => void;
  /** 非空时，user message 变成多模态 content 数组（文本在前、图片在后）。 */
  images?: ChatImagePart[];
  /** 仅由脚本注册入口为精确公司 GPT 调用启用的内部 usage 记账标记。 */
  usageContext?: LlmUsageContext;
}

export interface ChatResponseMetadata {
  requestedModel: string;
  responseModel: string | null;
  httpStatus: number | null;
  requestId: string | null;
  /** OpenAI 兼容响应的 choices[0].finish_reason；`length` 表示输出被 max_tokens 截断。 */
  finishReason: string | null;
}

/** Normalizes a (trailing-slash-stripped) base URL to the /chat/completions endpoint. */
function buildChatCompletionsUrl(baseUrl: string): string {
  return baseUrl.endsWith('/chat/completions')
    ? baseUrl
    : baseUrl.endsWith('/v1')
      ? `${baseUrl}/chat/completions`
      : `${baseUrl}/v1/chat/completions`;
}

/** null 表示请求中省略该参数，截断诊断也不能显示旧配置或业务层的默认值。 */
function requestMaxTokens(config: ProviderConfig, options: ChatOptions, runtime?: ScriptProviderRuntimeConfig): number | null {
  if (runtime && usesGatewayOutputLimit(runtime)) return null;
  return options.maxTokens ?? runtime?.maxTokens ?? config.maxTokens;
}

export async function chatCompletion(
  config: ProviderConfig,
  options: ChatOptions,
  runtime?: ScriptProviderRuntimeConfig
): Promise<string> {
  const baseUrl = (runtime?.baseUrl || config.defaultBaseUrl).replace(/\/$/, '');
  const apiKey = runtime?.apiKey;
  const model = runtime?.model || config.defaultModel;

  if (!apiKey) {
    throw new Error(`${config.name} API Key 未配置。请在供应商配置页填写。`);
  }

  const chatUrl = buildChatCompletionsUrl(baseUrl);

  const userContent = options.images?.length
    ? [
        { type: 'text', text: options.userPrompt },
        ...withImageLabels<Record<string, unknown>>(options.images, text => ({ type: 'text', text }), (image) => ({
          type: 'image_url',
          image_url: { url: resolveImageUrl(image) },
        })),
      ]
    : options.userPrompt;

  const modelKey = `${baseUrl}|${model}`;
  const maxTokens = requestMaxTokens(config, options, runtime);
  const body: Record<string, unknown> = {
    model,
    messages: [
      { role: 'system', content: options.systemPrompt },
      { role: 'user', content: userContent },
    ],
    ...(maxTokens === null ? {} : { max_tokens: maxTokens }),
  };
  if (isDefaultTemperatureOnlyModel(model) || defaultTemperatureOnlyModels.has(modelKey)) {
    body.temperature = 1;
  } else {
    body.temperature = options.temperature ?? 0.7;
  }

  // 记忆命中时首请求就不发送 response_format，避免每次业务调用都先挨一次 400。
  if (options.responseFormat === 'json_object' && !responseFormatRejectedModels.has(modelKey)) {
    body.response_format = { type: 'json_object' };
  }
  const streaming = Boolean(options.stream || options.onTextDelta || options.onReasoningDelta);
  if (streaming) {
    body.stream = true;
    body.stream_options = { include_usage: true };
  }

  const requestControl = createScriptProviderRequestControl({
    externalSignal: options.signal,
    timeoutMs: options.timeoutMs,
    defaultTimeoutMs: DEFAULT_CHAT_TIMEOUT_MS,
    providerName: config.name,
    timeoutMessage: (timeoutMs) => `${config.name} (openai-compatible) 请求超时（${timeoutMs}ms）`,
  });
  try {
    // 部分公司网关推理模型（如推理型 GPT-5-6-Luna-Standard）只接受默认 temperature=1，
    // 显式传其他值会被上游 400 拒绝；另一些网关会 400 拒绝 response_format。
    // 两者各按「移除/固定该参数后重试一次」降级，并按 `${baseUrl}|${model}` 记忆，
    // 后续调用首请求直接使用兼容参数。两项可连续命中，但每项最多重试一次。
    const serializedPrompt = JSON.stringify(body.messages);
    const send = async (requestBody: Record<string, unknown>) => {
      const usageAttempt = runtime
        ? beginLlmUsageCall(runtime, String(requestBody.model || model), options.usageContext)
        : null;
      const response = await fetch(chatUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(requestBody),
        signal: requestControl.signal,
      });
      return { response, usageAttempt };
    };

    let requestBody: Record<string, unknown> = { ...body };
    let { response: res, usageAttempt } = await send(requestBody);
    // 响应体只能消费一次：拿到非 2xx 立刻读成文本，后续所有判定都复用这一份。
    let errText = '';
    let temperatureRetried = false;
    let responseFormatRetried = false;

    while (!res.ok) {
      errText = await res.text();
      const rejection = res.status === 400
        ? (!temperatureRetried && 'temperature' in requestBody && isTemperatureRejection(errText)
          ? 'temperature'
          : !responseFormatRetried && 'response_format' in requestBody && isResponseFormatRejection(errText)
            ? 'response_format'
            : null)
        : null;
      if (!rejection) break;
      if (rejection === 'temperature') {
        temperatureRetried = true;
        requestBody = { ...requestBody, temperature: 1 };
      } else {
        responseFormatRetried = true;
        requestBody = Object.fromEntries(
          Object.entries(requestBody).filter(([key]) => key !== 'response_format'),
        );
      }
      ({ response: res, usageAttempt } = await send(requestBody));
      errText = '';
    }

    if (!res.ok) {
      // Only local diagnostic labels may enter persisted errors, never the
      // upstream body (which can echo prompts, credentials or signed URLs).
      throw createProviderHttpError({
        status: res.status,
        body: errText,
        executionScope: runtime?.executionScope,
        providerName: config.name,
      });
    }
    if (temperatureRetried) defaultTemperatureOnlyModels.add(modelKey);
    if (responseFormatRetried) responseFormatRejectedModels.add(modelKey);

    if (streaming) {
      if (!res.body) throw createProviderOutputError({ kind: 'empty_response', providerName: config.name });
      const streamed = await readStreamingChatResponse(res.body, requestControl.signal, {
        onTextDelta: options.onTextDelta,
        onReasoningDelta: options.onReasoningDelta,
      }, {
        providerName: config.name,
        executionScope: runtime?.executionScope,
      });
      options.onResponseMetadata?.({
        requestedModel: model,
        responseModel: streamed.responseModel,
        httpStatus: res.status,
        requestId: res.headers.get('x-request-id') ?? streamed.responseId,
        finishReason: streamed.finishReason,
      });
      finishLlmUsageCall(usageAttempt, {
        usage: streamed.usage,
        serializedPrompt,
        rawOutput: streamed.text,
        hasImages: Boolean(options.images?.length),
      });
      if (!streamed.text.trim() || isContentFilterFinishReason(streamed.finishReason)) {
        throw createProviderEmptyOutputError({
          providerName: config.name,
          finishReason: streamed.finishReason,
          reasoning: streamed.reasoning,
          maxTokens,
        });
      }
      return streamed.text;
    }

    const rawResponse = await res.text();
    let data: {
      choices?: Array<{
        message?: { content?: string; reasoning_content?: string; refusal?: string };
        finish_reason?: string | null;
      }>;
      usage?: unknown;
      model?: unknown;
      id?: unknown;
    };
    try {
      const parsed: unknown = JSON.parse(rawResponse);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('response body is not an object');
      data = parsed as typeof data;
    } catch {
      finishLlmUsageCall(usageAttempt, {
        usage: undefined,
        serializedPrompt,
        rawOutput: rawResponse,
        hasImages: Boolean(options.images?.length),
      });
      throw createProviderOutputError({
        kind: 'invalid_json',
        providerName: config.name,
        invalidJsonContext: 'response',
      });
    }
    const message = data.choices?.[0]?.message;
    // 正文优先取 message.content；reasoning_content 只用于诊断，绝不顶替正文解析。
    const rawText = typeof message?.content === 'string' ? message.content : '';
    const reasoningText = typeof message?.reasoning_content === 'string' ? message.reasoning_content : '';
    const finishReason = typeof message?.refusal === 'string' && message.refusal.trim() ? 'refusal'
      : typeof data.choices?.[0]?.finish_reason === 'string'
      ? data.choices[0].finish_reason : null;
    finishLlmUsageCall(usageAttempt, {
      usage: data.usage,
      serializedPrompt,
      rawOutput: rawText,
      hasImages: Boolean(options.images?.length),
    });
    options.onResponseMetadata?.({
      requestedModel: model,
      responseModel: typeof data.model === 'string' ? data.model : null,
      httpStatus: res.status,
      requestId: res.headers.get('x-request-id')
        ?? (typeof data.id === 'string' ? data.id : null),
      finishReason,
    });
    if (!rawText.trim() || isContentFilterFinishReason(finishReason)) {
      throw createProviderEmptyOutputError({
        providerName: config.name,
        finishReason,
        reasoning: reasoningText,
        maxTokens,
      });
    }
    return rawText;
  } catch (error) {
    return requestControl.rethrow(error);
  } finally {
    requestControl.dispose();
  }
}

async function readStreamingChatResponse(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  callbacks: {
    onTextDelta?: (accumulated: string) => void;
    onReasoningDelta?: (accumulated: string) => void;
  },
  errorContext: {
    providerName: string;
    executionScope?: ScriptProviderRuntimeConfig['executionScope'];
  },
): Promise<{
  text: string;
  reasoning: string;
  usage: unknown;
  responseModel: string | null;
  responseId: string | null;
  finishReason: string | null;
}> {
  let text = '';
  let reasoning = '';
  let usage: unknown;
  let responseModel: string | null = null;
  let responseId: string | null = null;
  let finishReason: string | null = null;
  await readSseStream(body, signal, {
    onLine(payload) {
      let event: Record<string, unknown>;
      try {
        event = JSON.parse(payload) as Record<string, unknown>;
      } catch {
        throw createProviderOutputError({
          kind: 'invalid_json',
          providerName: errorContext.providerName,
          invalidJsonContext: 'stream',
        });
      }
      if (event.error || event.type === 'error') {
        throw createProviderErrorFromBody({
          body: JSON.stringify(event.error ?? event),
          executionScope: errorContext.executionScope,
          providerName: errorContext.providerName,
        });
      }
      const choices = Array.isArray(event.choices) ? event.choices : [];
      if (typeof event.model === 'string') responseModel = event.model;
      if (typeof event.id === 'string') responseId = event.id;
      const choice = choices[0] && typeof choices[0] === 'object'
        ? (choices[0] as { delta?: Record<string, unknown>; finish_reason?: unknown })
        : undefined;
      // 兼容网关通常在 delta 为空的最后一条事件里给 finish_reason，必须单独捕获。
      if (typeof choice?.finish_reason === 'string' && finishReason !== 'refusal') finishReason = choice.finish_reason;
      const delta = choice?.delta;
      const content = typeof delta?.content === 'string' ? delta.content : '';
      const reasoningContent = typeof delta?.reasoning_content === 'string' ? delta.reasoning_content : '';
      if (typeof delta?.refusal === 'string' && delta.refusal.trim()) {
        finishReason = 'refusal';
      }
      if (content) {
        text += content;
        callbacks.onTextDelta?.(text);
      }
      if (reasoningContent) {
        reasoning += reasoningContent;
        callbacks.onReasoningDelta?.(reasoning);
      }
      if (event.usage && typeof event.usage === 'object') usage = event.usage;
    },
  });
  return { text, reasoning, usage, responseModel, responseId, finishReason };
}

// ── JSON extraction ──

/** 完整的 `...` 思考块（大小写不敏感，`think` / `thinking` 都算）。 */
const THINK_BLOCK_PATTERN = /<think(?:ing)?\b[^>]*>[\s\S]*?<\/think(?:ing)?\s*>/gi;
/**
 * 未闭合的尾部思考块：只有开标签没有闭标签。只能从开标签剥到结尾——
 * 若写成把 JSON 一起吞掉的贪婪匹配，会把正文本体吃掉。JSON 在标签之前时不受影响。
 */
const UNCLOSED_THINK_PATTERN = /<think(?:ing)?\b[^>]*>[\s\S]*$/i;
/** 代码围栏开标记（可带语言名，如 ```json）与游离的闭标记。 */
const CODE_FENCE_OPEN_PATTERN = /```[ \t]*(?:[A-Za-z0-9_+-]+)?[ \t]*\r?\n?/g;
const CODE_FENCE_CLOSE_PATTERN = /```/g;

/** 剥离完整与未闭合的思考块；未闭合标签一律剥到文本结尾。 */
function stripThinkBlocks(text: string): string {
  return text.replace(THINK_BLOCK_PATTERN, '').replace(UNCLOSED_THINK_PATTERN, '');
}

/** 剥离 Markdown 围栏标记，保留围栏内内容（前后说明文字交给括号平衡扫描）。 */
function stripCodeFences(text: string): string {
  return text.replace(CODE_FENCE_OPEN_PATTERN, '').replace(CODE_FENCE_CLOSE_PATTERN, '');
}

/**
 * 从 `start` 处的 `{` / `[` 起按括号平衡截取首个完整顶层值。
 * 字符串内的括号与 `\"` / `\\` 转义由状态机跳过；未闭合时返回 null。
 */
function sliceBalancedValue(text: string, start: number): string | null {
  const opener = text[start];
  const closer = opener === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (inString) {
      if (escaped) { escaped = false; continue; }
      if (character === '\\') { escaped = true; continue; }
      if (character === '"') inString = false;
      continue;
    }
    if (character === '"') { inString = true; continue; }
    if (character === opener) {
      depth += 1;
    } else if (character === closer) {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return null;
}

/** 候选文本是否（在修复裸控制字符后）能被 JSON 解析。 */
function parsesAsJson(text: string): boolean {
  try { JSON.parse(text); return true; } catch { /* 尝试修复裸控制字符 */ }
  const repaired = escapeRawControlChars(text);
  if (repaired === text) return false;
  try { JSON.parse(repaired); return true; } catch { return false; }
}

/** 跳过外围说明和推理，保留首个完整 JSON 值或待诊断的截断正文。 */
export function extractJson(rawText: string): string {
  const trimmed = rawText.trim();
  // 单独返回的字符串也可能包含括号、围栏或思考标签。只拆掉外层包装再解析它。
  const content = trimmed.replace(/^(?:<think(?:ing)?\b[^>]*>[\s\S]*?<\/think(?:ing)?\s*>\s*)+/i, '');
  const unwrapped = content.startsWith('```')
    ? content.replace(/^```[\w+-]*[ \t]*\r?\n/, '').replace(/\r?\n```$/, '').trim() : content;
  if (unwrapped.startsWith('"') && parsesAsJson(unwrapped)) return unwrapped;
  // 在候选 JSON 外跳过推理块；字符串中的标签、代码围栏和括号属于正文。
  const token = /<think(?:ing)?\b[^>]*>|[\[{]/gi;
  const closeThink = /<\/think(?:ing)?\s*>/gi;
  for (let match = token.exec(rawText); match; match = token.exec(rawText)) {
    if (match[0].startsWith('<')) {
      closeThink.lastIndex = token.lastIndex;
      if (!closeThink.exec(rawText)) break;
      token.lastIndex = closeThink.lastIndex;
      continue;
    }
    const candidate = sliceBalancedValue(rawText, match.index);
    // 顶层值被截断时，禁止把内层已闭合的数组或对象当成结果。
    if (candidate === null) return rawText.slice(match.index);
    if (parsesAsJson(candidate)) return candidate;
    token.lastIndex = match.index + candidate.length;
  }
  // 保留兼容接口原有的 JSON 标量支持。
  return stripCodeFences(stripThinkBlocks(trimmed)).trim();
}

/** 把字符串内部的裸换行/制表符转成合法转义；模型偶尔会在 JSON 字符串里直接换行。 */
function escapeRawControlChars(jsonText: string): string {
  let result = '';
  let inString = false;
  let escaped = false;
  for (const character of jsonText) {
    if (inString) {
      if (escaped) {
        result += character;
        escaped = false;
        continue;
      }
      if (character === '\\') {
        result += character;
        escaped = true;
        continue;
      }
      if (character === '"') {
        result += character;
        inString = false;
        continue;
      }
      if (character === '\n') { result += '\\n'; continue; }
      if (character === '\r') { result += '\\r'; continue; }
      if (character === '\t') { result += '\\t'; continue; }
      if (character < ' ') { continue; }
      result += character;
      continue;
    }
    if (character === '"') inString = true;
    result += character;
  }
  return result;
}

export interface JsonResponseContext {
  /** 上游 `finish_reason`；`length` 表示输出被 max_tokens 截断。 */
  finishReason?: string | null;
  /** 本次请求的 max_tokens 实值，仅用于截断诊断文案。 */
  maxTokens?: number | null;
}

export function parseJsonResponse<T>(rawText: string, providerName: string, context?: JsonResponseContext): T {
  const jsonText = extractJson(rawText);
  try {
    return JSON.parse(jsonText) as T;
  } catch {
    // 模型偶尔把换行直接写进 JSON 字符串；先修复控制字符再解析一次。
    const repaired = escapeRawControlChars(jsonText);
    if (repaired !== jsonText) {
      try { return JSON.parse(repaired) as T; } catch { /* 继续走下面的错误 */ }
    }
    // 持久化错误只记录本地诊断，避免回显原声台词、提示词与签名链接。
    // 命中 max_tokens 截断时，含糊的「无效 JSON」会让现场无法定位；给出可操作诊断。
    // 解析成功的 length 不报错：有些模型给完完整 JSON 才置 length。
    if (typeof context?.finishReason === 'string'
      && ['length', 'max_tokens'].includes(context.finishReason.toLowerCase())) {
      throw createProviderOutputError({
        kind: 'output_truncated',
        providerName,
        maxTokens: context.maxTokens,
      });
    }
    throw createProviderOutputError({ kind: 'invalid_json', providerName });
  }
}

export async function completeOpenAiCompatibleJson<T>(
  config: ProviderConfig,
  options: Omit<ChatOptions, 'responseFormat'>,
  runtime?: ScriptProviderRuntimeConfig
): Promise<T> {
  let finishReason: string | null = null;
  const rawText = await chatCompletion(
    config,
    {
      ...options,
      responseFormat: 'json_object',
      stream: Boolean(options.stream || options.onTextDelta || options.onReasoningDelta),
      // 只旁路捕获 finish_reason，不改变调用方已提供的 metadata 回调语义。
      onResponseMetadata: (metadata) => {
        finishReason = metadata.finishReason;
        options.onResponseMetadata?.(metadata);
      },
    },
    runtime,
  );
  return parseJsonResponse<T>(rawText, config.name, {
    finishReason,
    maxTokens: requestMaxTokens(config, options, runtime),
  });
}

// ── Prompt builders (shared across all providers) ──

export function buildAnalysisPrompt(input: AnalysisInput): string {
  const sellingPointsText = input.sellingPoints
    .filter(Boolean)
    .map((s, i) => `${i + 1}. ${s}`)
    .join('\n');

  return `你是一个专业的电商内容策略师。请分析以下产品卖点，根据目标人群和平台特性，为每个卖点排出优先级，并推荐最适合的脚本模版。

## 目标人群
${input.targetAudience || '未指定'}

## 平台
${input.platform || '通用'}

## 卖点列表
${sellingPointsText || '无'}

## 可用脚本模版
- pain_point：直击痛点 —— "你是不是也…" → 放大痛点 → 产品拯救
- scene_seeding：场景种草 —— 打造生活场景 → 产品自然出现 → 向往感拉满
- feature_showcase：功能展示 —— 参数/细节逐一亮相 → 每个镜头讲一个功能
- emotional：情感共鸣 —— 情绪故事先行 → 产品作为陪伴/解决方案出场
- comparison：对比测评 —— 使用前 vs 使用后 / A vs B → 差异可视化
- unboxing：开箱体验 —— 拆包 → 安装 → 第一印象 → 使用感受
- problem_solving：问题解决 —— 抛出具体问题 → 产品如何解决 → 效果验证

## 输出要求
请返回严格 JSON 格式（不要 markdown 代码块），结构如下：

{
  "rankings": [
    {
      "rank": 1,
      "title": "卖点原文",
      "priority": "highest",
      "reason": "为什么这个卖点对这个人群最重要，50字以内",
      "recommendedTemplateId": "pain_point",
      "recommendedTemplateName": "直击痛点",
      "targetHook": "一句话描述这个卖点如何打动目标人群"
    }
  ],
  "audienceInsight": "目标人群的核心决策链分析，50字以内",
  "platformAdvice": "针对该平台的脚本策略建议，50字以内"
}

## 注意事项
- priority 必须是 "highest"、"high"、"medium"、"low" 之一。
- recommendedTemplateId 必须是上面列出的 7 个模版 ID 之一。
- 排名必须覆盖所有输入的卖点。
- 分析要具体，不要泛泛而谈。
- 只返回 JSON，不要有其他内容。`;
}
