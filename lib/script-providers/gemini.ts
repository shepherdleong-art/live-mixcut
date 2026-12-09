/**
 * Gemini script generation provider.
 *
 * Supports two API styles:
 * - "openai-compatible": /v1/chat/completions proxy (default, uses shared adapter)
 * - "native": Gemini generateContent REST API
 *
 * Configure via env:
 *   GEMINI_BASE_URL   — API base (default: https://geekai.co/api)
 *   GEMINI_API_KEY    — API key
 *   GEMINI_MODEL      — Model name (default: gemini-3.5-flash)
 *   GEMINI_API_STYLE  — "native" or "openai-compatible" (default: openai-compatible)
 */

import type {
  ProviderConfig,
  ProviderMeta,
  AnalysisInput,
  AnalysisResult,
} from './types';
import type { ScriptProviderRuntimeConfig } from './config';
import { resolveStoredScriptProvider } from './store.ts';
import {
  chatCompletion,
  parseJsonResponse,
  buildAnalysisPrompt,
  type ChatImagePart,
  type ChatResponseMetadata,
} from './openai-compatible.ts';
import { geminiNativeCall } from './gemini-native.ts';

interface GeminiCallOptions {
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  images?: ChatImagePart[];
  onResponseMetadata?: (metadata: ChatResponseMetadata) => void;
}

// ── Provider Config ──

export const geminiConfig: ProviderConfig = {
  id: 'gemini',
  name: 'Gemini',
  apiStyle: 'openai-compatible',
  keyEnv: 'GEMINI_API_KEY',
  baseUrlEnv: 'GEMINI_BASE_URL',
  modelEnv: 'GEMINI_MODEL',
  defaultModel: 'gemini-3.5-flash',
  defaultBaseUrl: 'https://geekai.co/api',
  maxTokens: 8192,
};

// ── Helpers ──

export function isGeminiConfigured(): boolean {
  try {
    return resolveStoredScriptProvider('gemini').configured;
  } catch {
    return false;
  }
}

export function getGeminiModel(): string {
  return geminiConfig.defaultModel;
}

export function getGeminiMeta(): ProviderMeta {
  let supportsVision = false;
  try {
    supportsVision = resolveStoredScriptProvider('gemini').supportsVision;
  } catch {
    supportsVision = false;
  }
  return {
    id: geminiConfig.id,
    name: geminiConfig.name,
    model: getGeminiModel(),
    configured: isGeminiConfigured(),
    apiStyle: 'openai-compatible',
    supportsVision,
    executionScope: 'external',
  };
}

function getApiStyle(runtime?: ScriptProviderRuntimeConfig): 'native' | 'openai-compatible' {
  return runtime?.apiStyle === 'native-gemini' ? 'native' : 'openai-compatible';
}

// ── Unified call (routes to native or openai-compatible) ──

async function geminiCall(
  systemPrompt: string,
  userPrompt: string,
  responseFormat: 'json_object' | 'text' = 'json_object',
  runtime?: ScriptProviderRuntimeConfig,
  options?: GeminiCallOptions,
): Promise<string> {
  const apiStyle = getApiStyle(runtime);

  if (apiStyle === 'openai-compatible') {
    return chatCompletion(geminiConfig, {
      systemPrompt,
      userPrompt,
      temperature: options?.temperature ?? 0.7,
      maxTokens: options?.maxTokens ?? runtime?.maxTokens ?? geminiConfig.maxTokens,
      timeoutMs: options?.timeoutMs,
      signal: options?.signal,
      responseFormat,
      images: options?.images,
      onResponseMetadata: options?.onResponseMetadata,
    }, runtime);
  }

  // Native path: combine system + user into a single prompt (Gemini native doesn't have system role)
  const combined = `${systemPrompt}\n\n${userPrompt}`;
  return geminiNativeCall(geminiConfig, combined, runtime, options);
}

// ── Public API ──

export async function geminiAnalyzeSellingPoints(input: AnalysisInput, runtime?: ScriptProviderRuntimeConfig): Promise<AnalysisResult> {
  const systemPrompt = 'You are a professional e-commerce content strategist. Always respond with valid JSON only, no markdown fences.';
  const userPrompt = buildAnalysisPrompt(input);

  const rawText = await geminiCall(systemPrompt, userPrompt, 'json_object', runtime);
  return parseJsonResponse<AnalysisResult>(rawText, 'Gemini');
}

export async function geminiCompleteJson<T>(input: {
  systemPrompt: string;
  userPrompt: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  images?: ChatImagePart[];
  onResponseMetadata?: (metadata: ChatResponseMetadata) => void;
}, runtime?: ScriptProviderRuntimeConfig): Promise<T> {
  let finishReason: string | null = null;
  const rawText = await geminiCall(
    input.systemPrompt,
    input.userPrompt,
    'json_object',
    runtime,
    {
      temperature: input.temperature,
      maxTokens: input.maxTokens,
      timeoutMs: input.timeoutMs,
      signal: input.signal,
      images: input.images,
      onResponseMetadata: metadata => {
        finishReason = metadata.finishReason;
        input.onResponseMetadata?.(metadata);
      },
    },
  );
  return parseJsonResponse<T>(rawText, 'Gemini', {
    finishReason,
    maxTokens: input.maxTokens ?? runtime?.maxTokens ?? geminiConfig.maxTokens,
  });
}
