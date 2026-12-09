/**
 * Anthropic Messages adapter for providers exposed through POST /v1/messages.
 * Packy Anthropic-compatible groups authenticate with a bearer token; x-api-key
 * is sent as well for compatibility with standard Anthropic Messages servers.
 */

import type { ScriptProviderRuntimeConfig } from './config.ts';
import type { ChatOptions } from './openai-compatible.ts';
import { parseJsonResponse, withImageLabels } from './openai-compatible.ts';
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

const ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_ANTHROPIC_TIMEOUT_MS = 120_000;

export function usesAnthropicMessages(apiStyle: ApiStyle): boolean {
  return apiStyle === 'anthropic-messages';
}

function buildMessagesUrl(baseUrl: string): string {
  if (baseUrl.endsWith('/messages')) return baseUrl;
  if (baseUrl.endsWith('/v1')) return `${baseUrl}/messages`;
  return `${baseUrl}/v1/messages`;
}

export async function chatCompletion(
  config: ProviderConfig,
  options: ChatOptions,
  runtime?: ScriptProviderRuntimeConfig,
): Promise<string> {
  const baseUrl = (runtime?.baseUrl || config.defaultBaseUrl).replace(/\/$/, '');
  const apiKey = runtime?.apiKey;
  const model = runtime?.model || config.defaultModel;
  if (!apiKey) throw new Error(`${config.name} API Key 未配置。请在供应商配置页填写。`);

  const userContent = options.images?.length
    ? [
        ...withImageLabels<Record<string, unknown>>(options.images, text => ({ type: 'text', text }), (image) => (image.imageUrl
          ? {
              type: 'image',
              source: { type: 'url', url: image.imageUrl },
            }
          : {
              type: 'image',
              source: {
                type: 'base64',
                media_type: image.mimeType,
                data: image.imageBase64,
              },
            })),
        { type: 'text', text: options.userPrompt },
      ]
    : options.userPrompt;

  const body: Record<string, unknown> = {
    model,
    system: options.systemPrompt,
    messages: [{ role: 'user', content: userContent }],
    max_tokens: options.maxTokens ?? runtime?.maxTokens ?? config.maxTokens,
  };
  if (options.temperature !== undefined) body.temperature = options.temperature;
  const streaming = Boolean(options.stream || options.onTextDelta || options.onReasoningDelta);
  if (streaming) {
    body.stream = true;
    body.thinking = { type: 'enabled', budget_tokens: 2048 };
  }

  const requestControl = createScriptProviderRequestControl({
    externalSignal: options.signal,
    timeoutMs: options.timeoutMs,
    defaultTimeoutMs: DEFAULT_ANTHROPIC_TIMEOUT_MS,
    providerName: config.name,
    timeoutMessage: (timeoutMs) => `${config.name} (anthropic-messages) 请求超时（${timeoutMs}ms）`,
  });
  try {
    const response = await fetch(buildMessagesUrl(baseUrl), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: streaming ? 'text/event-stream' : 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'x-api-key': apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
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
    if (streaming) {
      if (!response.body) throw createProviderOutputError({ kind: 'empty_response', providerName: config.name });
      const streamed = await readAnthropicStream(response.body, requestControl.signal, {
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
    }

    const rawResponse = await response.text();
    let data: {
      id?: string;
      model?: string;
      content?: string | Array<{ type?: string; text?: string; thinking?: string }>;
      stop_reason?: string | null;
    };
    try {
      const parsed: unknown = JSON.parse(rawResponse);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('response body is not an object');
      }
      data = parsed as typeof data;
    } catch {
      throw createProviderOutputError({
        kind: 'invalid_json',
        providerName: config.name,
        invalidJsonContext: 'response',
      });
    }
    const finishReason = data.stop_reason === 'max_tokens' ? 'length' : data.stop_reason ?? null;
    options.onResponseMetadata?.({
      requestedModel: model,
      responseModel: typeof data.model === 'string' ? data.model : null,
      httpStatus: response.status,
      requestId: response.headers.get('x-request-id') ?? data.id ?? null,
      finishReason,
    });
    const rawText = typeof data.content === 'string'
      ? data.content
      : (data.content || [])
          .filter((block) => block.type === 'text' && typeof block.text === 'string')
          .map((block) => block.text)
          .join('');

    if (!rawText.trim() || isContentFilterFinishReason(finishReason)) {
      throw createProviderEmptyOutputError({
        providerName: config.name,
        finishReason,
        reasoning: Array.isArray(data.content)
          ? data.content.filter(block => block.type === 'thinking').map(block => block.thinking).join('')
          : undefined,
        maxTokens: options.maxTokens ?? runtime?.maxTokens ?? config.maxTokens,
      });
    }
    return rawText;
  } catch (error) {
    return requestControl.rethrow(error);
  } finally {
    requestControl.dispose();
  }
}

async function readAnthropicStream(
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
): Promise<{ text: string; reasoning: string; responseModel: string | null; responseId: string | null; finishReason: string | null }> {
  let text = '';
  let reasoning = '';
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
      if (event.error) {
        throw createProviderErrorFromBody({
          body: JSON.stringify(event.error),
          executionScope: errorContext.executionScope,
          providerName: errorContext.providerName,
        });
      }
      if (event.type === 'message_start' && event.message && typeof event.message === 'object') {
        const message = event.message as { id?: unknown; model?: unknown };
        if (typeof message.model === 'string') responseModel = message.model;
        if (typeof message.id === 'string') responseId = message.id;
      }
      if (event.type === 'content_block_delta' && event.delta && typeof event.delta === 'object') {
        const delta = event.delta as { type?: unknown; text?: unknown; thinking?: unknown };
        if (delta.type === 'text_delta' && typeof delta.text === 'string') {
          text += delta.text;
          callbacks.onTextDelta?.(text);
        } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
          reasoning += delta.thinking;
          callbacks.onReasoningDelta?.(reasoning);
        }
      }
      if (event.type === 'message_delta' && event.delta && typeof event.delta === 'object') {
        const stopReason = (event.delta as { stop_reason?: unknown }).stop_reason;
        if (typeof stopReason === 'string') finishReason = stopReason === 'max_tokens' ? 'length' : stopReason;
      }
    },
  });
  return { text, reasoning, responseModel, responseId, finishReason };
}

export async function completeAnthropicMessagesJson<T>(
  config: ProviderConfig,
  options: Omit<ChatOptions, 'responseFormat'>,
  runtime?: ScriptProviderRuntimeConfig,
): Promise<T> {
  let finishReason: string | null = null;
  const rawText = await chatCompletion(
    config,
    {
      ...options,
      responseFormat: 'json_object',
      stream: Boolean(options.stream || options.onTextDelta || options.onReasoningDelta),
      onResponseMetadata: metadata => {
        finishReason = metadata.finishReason;
        options.onResponseMetadata?.(metadata);
      },
    },
    runtime,
  );
  return parseJsonResponse<T>(rawText, config.name, {
    finishReason,
    maxTokens: options.maxTokens ?? runtime?.maxTokens ?? config.maxTokens,
  });
}
