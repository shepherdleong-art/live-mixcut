/**
 * OpenAI Responses adapter for proxy models exposed only through /v1/responses.
 * Packy returns usable output only through SSE, so streaming is mandatory.
 */

import type { ScriptProviderRuntimeConfig } from './config.ts';
import type { ChatOptions } from './openai-compatible.ts';
import { parseJsonResponse, resolveImageUrl, withImageLabels } from './openai-compatible.ts';
import { createScriptProviderRequestControl } from './request-control.ts';
import { readSseStream } from './sse.ts';
import type { ApiStyle, ProviderConfig } from './types.ts';
import {
  createProviderErrorFromBody,
  createProviderEmptyOutputError,
  createProviderHttpError,
  createProviderOutputError,
  isContentFilterFinishReason,
} from './error-diagnostics.ts';

const DEFAULT_RESPONSES_TIMEOUT_MS = 120_000;

export function usesOpenAiResponses(apiStyle: ApiStyle): boolean {
  return apiStyle === 'openai-responses';
}

type ResponsesChatOptions = ChatOptions & { timeoutMs?: number };

function buildResponsesUrl(baseUrl: string): string {
  if (baseUrl.endsWith('/responses')) return baseUrl;
  if (baseUrl.endsWith('/v1')) return `${baseUrl}/responses`;
  return `${baseUrl}/v1/responses`;
}

function eventErrorBody(event: Record<string, unknown>): Record<string, unknown> | string {
  if (event.error) return event.error as Record<string, unknown> | string;
  const response = event.response;
  if (response && typeof response === 'object' && 'error' in response) {
    const responseError = (response as { error?: unknown }).error;
    if (responseError) return responseError as Record<string, unknown> | string;
  }
  return event;
}

function consumeResponsesEvent(
  payload: string,
  onTextDelta: (accumulated: string) => void,
  onReasoningDelta: (accumulated: string) => void,
  onResponseIdentity: (identity: { id: string | null; model: string | null }) => void,
  onFinishReason: (finishReason: string | null) => void,
  errorContext: { providerName: string; executionScope?: ScriptProviderRuntimeConfig['executionScope'] },
): void {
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

  const type = String(event.type || '');
  if (type === 'response.refusal.delta' || type === 'response.refusal.done') {
    throw createProviderEmptyOutputError({ providerName: errorContext.providerName, finishReason: 'refusal' });
  }
  if (event.response && typeof event.response === 'object') {
    const response = event.response as {
      id?: unknown;
      model?: unknown;
      status?: unknown;
      incomplete_details?: { reason?: unknown } | null;
    };
    onResponseIdentity({
      id: typeof response.id === 'string' ? response.id : null,
      model: typeof response.model === 'string' ? response.model : null,
    });
    const incompleteReason = response.incomplete_details?.reason;
    if (incompleteReason === 'content_filter') {
      onFinishReason('content_filter');
    } else if (response.status === 'incomplete' || incompleteReason === 'max_output_tokens') {
      onFinishReason('length');
    }
  }
  if (type === 'response.output_text.delta') {
    onTextDelta(String(event.delta || ''));
    return;
  }
  if (type === 'response.reasoning_summary_text.delta') {
    onReasoningDelta(String(event.delta || ''));
    return;
  }
  if (type === 'response.failed' || type === 'error') {
    throw createProviderErrorFromBody({
      body: JSON.stringify(eventErrorBody(event)),
      executionScope: errorContext.executionScope,
      providerName: errorContext.providerName,
    });
  }
}

interface ResponsesReadOptions {
  onTextDelta?: (accumulated: string) => void;
  onReasoningDelta?: (accumulated: string) => void;
}

async function readResponsesText(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  callbacks: ResponsesReadOptions,
  errorContext: { providerName: string; executionScope?: ScriptProviderRuntimeConfig['executionScope'] },
): Promise<{ text: string; reasoning: string; responseModel: string | null; responseId: string | null; finishReason: string | null }> {
  let text = '';
  let reasoning = '';
  let responseModel: string | null = null;
  let responseId: string | null = null;
  let finishReason: string | null = null;
  await readSseStream(body, signal, {
    onLine: (payload) => consumeResponsesEvent(
      payload,
      (delta) => {
        text += delta;
        callbacks.onTextDelta?.(text);
      },
      (delta) => {
        reasoning += delta;
        callbacks.onReasoningDelta?.(reasoning);
      },
      identity => {
        if (identity.id) responseId = identity.id;
        if (identity.model) responseModel = identity.model;
      },
      reason => {
        finishReason = reason;
      },
      errorContext,
    ),
  });
  return { text, reasoning, responseModel, responseId, finishReason };
}

export async function chatCompletion(
  config: ProviderConfig,
  options: ResponsesChatOptions,
  runtime?: ScriptProviderRuntimeConfig
): Promise<string> {
  const baseUrl = (runtime?.baseUrl || config.defaultBaseUrl).replace(/\/$/, '');
  const apiKey = runtime?.apiKey;
  const model = runtime?.model || config.defaultModel;
  if (!apiKey) throw new Error(`${config.name} API Key 未配置。请在供应商配置页填写。`);

  const userContent = [
    { type: 'input_text', text: options.userPrompt },
    ...withImageLabels<Record<string, unknown>>(options.images || [], text => ({ type: 'input_text', text }), (image) => ({
      type: 'input_image',
      image_url: resolveImageUrl(image),
    })),
  ];
  const body: Record<string, unknown> = {
    model,
    stream: true,
    input: [
      { role: 'system', content: options.systemPrompt },
      { role: 'user', content: userContent },
    ],
    max_output_tokens: options.maxTokens ?? runtime?.maxTokens ?? config.maxTokens,
    reasoning: { summary: 'auto' },
  };

  const requestControl = createScriptProviderRequestControl({
    externalSignal: options.signal,
    timeoutMs: options.timeoutMs,
    defaultTimeoutMs: DEFAULT_RESPONSES_TIMEOUT_MS,
    providerName: config.name,
    timeoutMessage: (timeoutMs) => `${config.name} (openai-responses) 请求超时（${timeoutMs}ms）`,
  });
  try {
    const response = await fetch(buildResponsesUrl(baseUrl), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: requestControl.signal,
    });
    if (!response.ok) {
      const errorText = await response.text();
      throw createProviderHttpError({
        status: response.status,
        body: errorText,
        executionScope: runtime?.executionScope,
        providerName: config.name,
      });
    }
    if (!response.body) throw createProviderOutputError({ kind: 'empty_response', providerName: config.name });
    const streamed = await readResponsesText(response.body, requestControl.signal, {
      onTextDelta: options.onTextDelta,
      onReasoningDelta: options.onReasoningDelta,
    }, {
      providerName: config.name,
      executionScope: runtime?.executionScope,
    });
    options.onResponseMetadata?.({
      requestedModel: model,
      responseModel: streamed.responseModel,
      httpStatus: response.status,
      requestId: response.headers.get('x-request-id') ?? streamed.responseId,
      finishReason: streamed.finishReason,
    });
    if (!streamed.text.trim() || isContentFilterFinishReason(streamed.finishReason)) {
      throw createProviderEmptyOutputError({
        providerName: config.name,
        finishReason: streamed.finishReason,
        reasoning: streamed.reasoning,
        maxTokens: options.maxTokens ?? runtime?.maxTokens ?? config.maxTokens,
      });
    }
    return streamed.text;
  } catch (error) {
    return requestControl.rethrow(error);
  } finally {
    requestControl.dispose();
  }
}

export async function completeOpenAiResponsesJson<T>(
  config: ProviderConfig,
  options: Omit<ChatOptions, 'responseFormat'>,
  runtime?: ScriptProviderRuntimeConfig
): Promise<T> {
  let finishReason: string | null = null;
  const rawText = await chatCompletion(config, {
    ...options,
    responseFormat: 'json_object',
    onResponseMetadata: metadata => {
      finishReason = metadata.finishReason;
      options.onResponseMetadata?.(metadata);
    },
  }, runtime);
  return parseJsonResponse<T>(rawText, config.name, {
    finishReason,
    maxTokens: options.maxTokens ?? runtime?.maxTokens ?? config.maxTokens,
  });
}
