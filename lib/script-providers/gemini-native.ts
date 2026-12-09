import type { ScriptProviderRuntimeConfig } from './config.ts';
import type { ChatImagePart, ChatResponseMetadata } from './openai-compatible.ts';
import { createScriptProviderRequestControl } from './request-control.ts';
import type { ProviderConfig } from './types.ts';
import {
  createProviderEmptyOutputError,
  createProviderHttpError,
  createProviderOutputError,
} from './error-diagnostics.ts';

const DEFAULT_GEMINI_TIMEOUT_MS = 120_000;
const BLOCKED_FINISH_REASONS = new Set([
  'SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII',
  'IMAGE_SAFETY', 'IMAGE_PROHIBITED_CONTENT', 'IMAGE_RECITATION',
]);

export interface GeminiNativeCallOptions {
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  images?: ChatImagePart[];
  onResponseMetadata?: (metadata: ChatResponseMetadata) => void;
}

export async function geminiNativeCall(
  config: ProviderConfig,
  prompt: string,
  runtime?: ScriptProviderRuntimeConfig,
  options?: GeminiNativeCallOptions,
): Promise<string> {
  const baseUrl = (runtime?.baseUrl || config.defaultBaseUrl).replace(/\/$/, '');
  const apiKey = runtime?.apiKey;
  const model = runtime?.model || config.defaultModel;
  if (!apiKey) throw new Error('Gemini API Key 未配置。请在供应商配置页填写。');

  const url = `${baseUrl}/v1beta/models/${model}:generateContent?key=${apiKey}`;
  const parts: Array<Record<string, unknown>> = [{ text: prompt }];
  for (const image of options?.images ?? []) {
    if (!image.imageBase64) throw new Error('Gemini 原生接口只支持 base64 图片输入');
    if (image.label) parts.push({ text: image.label });
    parts.push({ inlineData: { mimeType: image.mimeType, data: image.imageBase64 } });
  }

  const requestControl = createScriptProviderRequestControl({
    externalSignal: options?.signal,
    timeoutMs: options?.timeoutMs,
    defaultTimeoutMs: DEFAULT_GEMINI_TIMEOUT_MS,
    providerName: config.name,
    timeoutMessage: timeoutMs => `Gemini (native) 请求超时（${timeoutMs}ms）`,
  });
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts }],
        generationConfig: {
          temperature: options?.temperature ?? 0.7,
          maxOutputTokens: options?.maxTokens ?? runtime?.maxTokens ?? config.maxTokens,
        },
      }),
      signal: requestControl.signal,
    });
    if (!res.ok) {
      const errText = await res.text();
      throw createProviderHttpError({
        status: res.status,
        body: errText,
        executionScope: runtime?.executionScope,
        providerName: config.name,
      });
    }
    const rawResponse = await res.text();
    let data: {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> }; finishReason?: string }>;
      promptFeedback?: { blockReason?: string };
      modelVersion?: string;
    };
    try {
      data = JSON.parse(rawResponse) as typeof data;
    } catch {
      throw createProviderOutputError({
        kind: 'invalid_json',
        providerName: config.name,
        invalidJsonContext: 'response',
      });
    }
    const candidate = data.candidates?.[0];
    const finishReason = candidate?.finishReason;
    options?.onResponseMetadata?.({
      requestedModel: model,
      responseModel: typeof data.modelVersion === 'string' ? data.modelVersion : null,
      httpStatus: res.status,
      requestId: res.headers.get('x-request-id'),
      finishReason: finishReason === 'MAX_TOKENS' ? 'length' : finishReason ?? null,
    });
    const blockReason = data.promptFeedback?.blockReason;
    if ((blockReason && blockReason !== 'BLOCK_REASON_UNSPECIFIED') || BLOCKED_FINISH_REASONS.has(finishReason ?? '')) {
      throw createProviderEmptyOutputError({ providerName: config.name, finishReason: 'content_filter' });
    }
    const replyParts = candidate?.content?.parts ?? [];
    const rawText = replyParts.filter(part => !part.thought).map(part => part.text).join('');
    if (!rawText.trim()) {
      throw createProviderEmptyOutputError({
        providerName: config.name, finishReason,
        reasoning: replyParts.filter(part => part.thought).map(part => part.text).join(''),
        maxTokens: options?.maxTokens ?? runtime?.maxTokens ?? config.maxTokens,
      });
    }
    return rawText;
  } catch (error) {
    return requestControl.rethrow(error);
  } finally {
    requestControl.dispose();
  }
}
