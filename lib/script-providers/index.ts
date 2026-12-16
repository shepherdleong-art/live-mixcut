/**
 * Script Provider Registry
 *
 * Unified entry point for script generation LLM providers.
 * Provider credentials are resolved from local SQLite settings.
 */

import type {
  ProviderConfig,
  ProviderMeta,
  AnalysisInput,
  AnalysisResult,
} from './types.ts';
import {
  chatCompletion,
  buildAnalysisPrompt,
  completeOpenAiCompatibleJson,
  parseJsonResponse,
  type ChatImagePart,
  type ChatResponseMetadata,
} from './openai-compatible.ts';
import {
  chatCompletion as responsesChatCompletion,
  completeOpenAiResponsesJson,
  usesOpenAiResponses,
} from './openai-responses.ts';
import {
  chatCompletion as anthropicChatCompletion,
  completeAnthropicMessagesJson,
  usesAnthropicMessages,
} from './anthropic-messages.ts';
import { geminiAnalyzeSellingPoints, geminiCompleteJson } from './gemini.ts';
import { toScriptProviderMeta, usesGatewayOutputLimit } from './config.ts';
import { isCosMediaConfigured, tryUploadBufferToCosAndSign } from '../cos-media.ts';
import type { LlmUsageContext, LlmUsageContextInput } from '../usage-llm.ts';
import {
  ProviderExecutionGateError,
  assertProviderExecutionAvailable,
  evaluateProviderExecutionGate,
} from '../provider-execution-gate.ts';
import {
  listScriptProviderMeta,
  resolveStoredScriptProvider,
  getScriptProviderDefaults,
} from './store.ts';

export type {
  ProviderConfig,
  ProviderMeta,
  AnalysisInput,
  AnalysisResult,
  ScriptOutput,
  ScriptSegment,
  DroppedShot,
  SellingPointMapEntry,
  SelectedSellingPoint,
  SellingPointRanking,
  ScriptStrategyAnalysisV3,
  ScriptOutputV3,
  ScriptSegmentV3,
  StoredScriptOutput,
} from './types.ts';

export {
  ProviderDiagnosticError,
  isProviderDiagnosticError,
  isRetryableProviderErrorCategory,
  normalizeProviderError,
  providerErrorCategories,
} from './error-diagnostics.ts';
export type {
  ProviderErrorCategory,
  ProviderOutputFailure,
} from './error-diagnostics.ts';

export function getAvailableProviders(): ProviderMeta[] {
  return listScriptProviderMeta();
}

export function getProviderMeta(providerId: string): ProviderMeta | undefined {
  return getAvailableProviders().find((p) => p.id === providerId);
}

export function estimateVisionAnalysisCost(providerId: string, requestCount: number): number {
  const runtime = resolveStoredScriptProvider(providerId);
  return Number((Math.max(0, Math.trunc(requestCount)) * runtime.visionCostPerRequest).toFixed(6));
}

function resolveConfig(providerId: string): ProviderConfig {
  return getScriptProviderDefaults(providerId);
}

function checkConfigured(providerId: string): void {
  const runtime = resolveStoredScriptProvider(providerId);
  if (!runtime.enabled) throw new Error(`${runtime.name} 已停用，请在辅助 AI 设置中启用。`);
  const meta = toScriptProviderMeta(runtime);
  if (!meta.configured) {
    throw new Error(`${runtime.name} 未配置完整：${runtime.missing.join(', ')}`);
  }
}

export async function assertStoredScriptProviderExecutionAvailable(
  providerId: string,
  options: {
    capability: 'model' | 'media';
    mediaTransportAvailable?: boolean;
  },
): Promise<void> {
  checkConfigured(providerId);
  const runtime = resolveStoredScriptProvider(providerId);
  await assertProviderExecutionAvailable(runtime, options);
}

function assertExternalProviderExecutionAvailable(
  runtime: ReturnType<typeof resolveStoredScriptProvider>,
  capability: 'model' | 'media',
): void {
  const result = evaluateProviderExecutionGate({ provider: runtime, capability });
  if (!result.allowed) {
    throw new ProviderExecutionGateError(result.code, result.message, result.executionScope);
  }
}

export async function completeJson<T>(input: {
  providerId: string;
  /** 任务快照固定的模型；提供时覆盖当前供应商配置，避免排队期间配置漂移改变实际调用。 */
  model?: string;
  systemPrompt: string;
  userPrompt: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  images?: Array<{ mimeType: string; imageBase64: string; label?: string }>;
  preserveImageBytes?: boolean;
  usageContext?: LlmUsageContextInput;
  onTextDelta?: (accumulated: string) => void;
  onReasoningDelta?: (accumulated: string) => void;
  onResponseMetadata?: (metadata: ChatResponseMetadata) => void;
}): Promise<T> {
  checkConfigured(input.providerId);
  const storedRuntime = resolveStoredScriptProvider(input.providerId);
  const runtime = input.model?.trim() ? { ...storedRuntime, model: input.model.trim() } : storedRuntime;
  const capability = input.images?.length ? 'media' : 'model';
  let images: ChatImagePart[] | undefined = input.images;
  if (runtime.executionScope === 'company') {
    // 公司视觉调用的图片必须经受控媒体传输（COS 上传 + 预签名 URL），不内联 base64；
    // COS 未配置时门禁失败关闭。
    await assertProviderExecutionAvailable(runtime, {
      capability,
      mediaTransportAvailable: isCosMediaConfigured(),
    });
    if (input.images?.length) {
      images = await Promise.all(input.images.map(async (image) => {
        const imageUrl = await tryUploadBufferToCosAndSign(Buffer.from(image.imageBase64, 'base64'), image.mimeType, input.preserveImageBytes ? { compress: false } : undefined);
        if (!imageUrl) {
          throw new Error('公司供应商的视觉媒体传输未配置：请在 .env.local 配置 CREATIVE_STUDIO_COS_SECRET_ID / CREATIVE_STUDIO_COS_SECRET_KEY / CREATIVE_STUDIO_COS_DOMAIN 后重启');
        }
        return { mimeType: image.mimeType, imageUrl, ...(image.label ? { label: image.label } : {}) };
      }));
    }
  } else {
    // 保持直连路径同步：创建请求后立即 abort 时，供应商 Adapter 必须已经接管 signal。
    assertExternalProviderExecutionAvailable(runtime, capability);
  }
  const defaultOptions = {
    usageContext: { enabled: true } satisfies LlmUsageContext,
  };
  const options = {
    ...defaultOptions,
    systemPrompt: input.systemPrompt,
    userPrompt: input.userPrompt,
    temperature: input.temperature,
    maxTokens: input.maxTokens,
    timeoutMs: input.timeoutMs,
    signal: input.signal,
    images,
    onTextDelta: input.onTextDelta,
    onReasoningDelta: input.onReasoningDelta,
    onResponseMetadata: input.onResponseMetadata,
    usageContext: {
      ...defaultOptions.usageContext,
      ...(input.usageContext ?? {}),
      enabled: true,
    } satisfies LlmUsageContext,
  };

  if (runtime.apiStyle === 'native-gemini') {
    return geminiCompleteJson<T>(options, runtime);
  }

  if (usesOpenAiResponses(runtime.apiStyle)) {
    return completeOpenAiResponsesJson<T>(resolveConfig(input.providerId), options, runtime);
  }

  if (usesAnthropicMessages(runtime.apiStyle)) {
    return completeAnthropicMessagesJson<T>(resolveConfig(input.providerId), options, runtime);
  }

  return completeOpenAiCompatibleJson<T>(resolveConfig(input.providerId), options, runtime);
}

export async function analyzeSellingPoints(
  input: AnalysisInput,
  providerId: string,
  usageContext?: LlmUsageContextInput,
): Promise<AnalysisResult> {
  checkConfigured(providerId);
  const runtime = resolveStoredScriptProvider(providerId);
  if (runtime.executionScope === 'company') {
    await assertProviderExecutionAvailable(runtime, { capability: 'model' });
  } else {
    assertExternalProviderExecutionAvailable(runtime, 'model');
  }

  const systemPrompt =
    'You are a professional e-commerce content strategist. Always respond with valid JSON only, no markdown fences.';
  const userPrompt = buildAnalysisPrompt(input);

  if (runtime.apiStyle === 'native-gemini') {
    return geminiAnalyzeSellingPoints(input, runtime);
  }

  const config = resolveConfig(providerId);
  const completion = usesOpenAiResponses(runtime.apiStyle)
    ? responsesChatCompletion
    : usesAnthropicMessages(runtime.apiStyle)
      ? anthropicChatCompletion
      : chatCompletion;
  const defaultCompletionOptions = {
    usageContext: { enabled: true } satisfies LlmUsageContext,
  };
  let lastFinishReason: string | null = null;
  const completionOptions = {
    ...defaultCompletionOptions,
    systemPrompt,
    userPrompt,
    temperature: 0.7,
    maxTokens: runtime.maxTokens,
    responseFormat: 'json_object',
    onResponseMetadata: (metadata: ChatResponseMetadata) => { lastFinishReason = metadata.finishReason; },
    usageContext: {
      ...defaultCompletionOptions.usageContext,
      ...(usageContext ?? {}),
      enabled: true,
    } satisfies LlmUsageContext,
  } as const;
  const rawText = runtime.apiStyle === 'openai-compatible'
    ? await chatCompletion(config, completionOptions, runtime)
    : await completion(config, completionOptions, runtime);

  return parseJsonResponse<AnalysisResult>(rawText, config.name, {
    finishReason: lastFinishReason,
    maxTokens: usesGatewayOutputLimit(runtime) ? null : runtime.maxTokens,
  });
}
