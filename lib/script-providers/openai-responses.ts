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

function eventErrorMessage(event: Record<string, unknown>): string {
  const directError = event.error;
  if (typeof directError === 'string') return directError;
  if (directError && typeof directError === 'object' && 'message' in directError) {
    return String((directError as { message?: unknown }).message || 'unknown error');
  }
  const response = event.response;
  if (response && typeof response === 'object' && 'error' in response) {
    const responseError = (response as { error?: unknown }).error;
    if (responseError && typeof responseError === 'object' && 'message' in responseError) {
      return String((responseError as { message?: unknown }).message || 'unknown error');
    }
  }
  return 'unknown error';
}

function consumeResponsesEvent(
  payload: string,
  onTextDelta: (accumulated: string) => void,
  onReasoningDelta: (accumulated: string) => void,
  onResponseIdentity: (identity: { id: string | null; model: string | null }) => void,
): void {
  let event: Record<string, unknown>;
  try {
    event = JSON.parse(payload) as Record<string, unknown>;
  } catch {
    throw new Error(`OpenAI Responses 返回了无效 SSE JSON: ${payload.slice(0, 300)}`);
  }

  const type = String(event.type || '');
  if (event.response && typeof event.response === 'object') {
    const response = event.response as { id?: unknown; model?: unknown };
    onResponseIdentity({
      id: typeof response.id === 'string' ? response.id : null,
      model: typeof response.model === 'string' ? response.model : null,
    });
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
    throw new Error(`OpenAI Responses 流失败: ${eventErrorMessage(event)}`);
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
): Promise<{ text: string; responseModel: string | null; responseId: string | null }> {
  let text = '';
  let reasoning = '';
  let responseModel: string | null = null;
  let responseId: string | null = null;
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
    ),
  });
  return { text, responseModel, responseId };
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
      throw new Error(`${config.name} (openai-responses) error ${response.status}: ${errorText.slice(0, 500)}`);
    }
    if (!response.body) throw new Error('OpenAI Responses 返回了空响应流');
    const streamed = await readResponsesText(response.body, requestControl.signal, {
      onTextDelta: options.onTextDelta,
      onReasoningDelta: options.onReasoningDelta,
    });
    options.onResponseMetadata?.({
      requestedModel: model,
      responseModel: streamed.responseModel,
      httpStatus: response.status,
      requestId: response.headers.get('x-request-id') ?? streamed.responseId,
      finishReason: null,
    });
    if (!streamed.text.trim()) throw new Error(`${config.name} (openai-responses) 返回了空响应`);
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
  const rawText = await chatCompletion(config, { ...options, responseFormat: 'json_object' }, runtime);
  return parseJsonResponse<T>(rawText, config.name);
}
