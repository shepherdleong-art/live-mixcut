import type { ApiStyle, ProviderConfig, ProviderExecutionScope, ProviderMeta } from './types';

type EnvMap = Record<string, string | undefined>;

export interface ScriptProviderDbConfig {
  baseUrl?: string | null;
  apiKey?: string | null;
  model?: string | null;
  /** The persisted adapter identity; do not derive usage identity from apiStyle. */
  type?: string | null;
  apiStyle?: ApiStyle | null;
  enabled?: number | boolean | null;
  maxTokens?: number | null;
  supportsVision?: number | boolean | null;
  visionCostPerRequest?: number | null;
  executionScope?: ProviderExecutionScope | string | null;
}

export interface ScriptProviderRuntimeConfig {
  id: string;
  name: string;
  /** The database's real provider type, kept separate from the transport protocol. */
  type?: string;
  apiStyle: ApiStyle;
  baseUrl: string;
  apiKey: string;
  model: string;
  maxTokens: number;
  enabled: boolean;
  configured: boolean;
  missing: string[];
  hasApiKey: boolean;
  supportsVision: boolean;
  visionCostPerRequest: number;
  executionScope: ProviderExecutionScope;
}

export const scriptProviderApiStyleOptions: ReadonlyArray<{
  value: ApiStyle;
  label: string;
}> = [
  { value: 'openai-compatible', label: 'OpenAI-compatible（/v1/chat/completions）' },
  { value: 'openai-responses', label: 'OpenAI Responses（/v1/responses）' },
  { value: 'anthropic-messages', label: 'Anthropic Messages（/v1/messages）' },
  { value: 'native-gemini', label: 'Native Gemini（generateContent）' },
];

export function scriptProviderProtocolFields(apiStyle: ApiStyle): {
  type: ApiStyle;
  apiStyle: ApiStyle;
} {
  return { type: apiStyle, apiStyle };
}

/** 公司网关内置视觉模型的规范模型名；LiteLLM 的 `model_name` 必须与之完全一致。 */
export const COMPANY_LUNA_MODEL = 'GPT-5-6-Luna-Standard';
export const COMPANY_DEEPSEEK_FLASH_MODEL = 'DeepSeek-V4-1-Flash-OpenAi';

/** 公司 DeepSeek 的推理和正文共用输出额度，交给网关决定。旧库的数值保留给其他连接方式。 */
export function usesGatewayOutputLimit(provider: Pick<ScriptProviderRuntimeConfig, 'apiStyle' | 'executionScope' | 'model'>): boolean {
  return provider.apiStyle === 'openai-compatible' && provider.executionScope === 'company'
    && /^deepseek(?:-|$)/i.test(provider.model.trim());
}

/**
 * 公司网关默认本机代理地址。
 *
 * 端口必须与启动器实际监听的端口一致，否则播种出来的供应商行指向空端口：
 * 显式设置 `CREATIVE_STUDIO_LITELLM_PORT` 时以它为准；未设置时按平台取启动器默认值
 * （Windows `scripts/windows/litellm.mjs` 用 4001，macOS `scripts/start-litellm.sh`
 * 用 4000）。早期版本无条件回退 4000，Windows 新装因此把两个公司视觉模型都播种到
 * 本机 4000 —— 那里的代理不归本应用管，模型名对不上。
 */
export function companyGatewayBaseUrl(platform: NodeJS.Platform = process.platform): string {
  const override = (process.env.CREATIVE_STUDIO_LITELLM_PORT || '').trim();
  if (override) return `http://127.0.0.1:${override}`;
  return `http://127.0.0.1:${platform === 'win32' ? '4001' : '4000'}`;
}

/**
 * 内置条目 id → 公司网关模型名。出现在这里的条目播种为
 * `executionScope='company'`、`supportsVision=1` 并指向本机网关；
 * 其余内置条目保持外部直连预设。
 */
export const companyProviderModelPresets: Readonly<Record<string, string>> = {
  gpt: COMPANY_LUNA_MODEL,
  deepseek: COMPANY_DEEPSEEK_FLASH_MODEL,
};

/**
 * 按账单口径计价的受控模型（规范名小写）。这些条目的视觉单次成本由
 * `lib/usage-pricing.ts` 的账本口径决定，设置页不允许用 UI 值覆盖。
 */
export const billingFixedVisionModels: ReadonlySet<string> = new Set(
  Object.values(companyProviderModelPresets).map((model) => model.toLowerCase()),
);

export const defaultScriptProviderConfigs: ProviderConfig[] = [
  {
    id: 'gemini',
    name: 'Gemini',
    apiStyle: 'openai-compatible',
    keyEnv: 'GEMINI_API_KEY',
    baseUrlEnv: 'GEMINI_BASE_URL',
    modelEnv: 'GEMINI_MODEL',
    defaultModel: 'gemini-3.5-flash',
    defaultBaseUrl: 'https://geekai.co/api',
    maxTokens: 8192,
  },
  {
    id: 'qwen',
    name: '通义千问',
    apiStyle: 'openai-compatible',
    keyEnv: 'QWEN_API_KEY',
    baseUrlEnv: 'QWEN_BASE_URL',
    modelEnv: 'QWEN_MODEL',
    defaultModel: 'qwen-max',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode',
    maxTokens: 8192,
  },
  {
    id: 'kimi',
    name: 'Kimi（月之暗面）',
    apiStyle: 'openai-compatible',
    keyEnv: 'KIMI_API_KEY',
    baseUrlEnv: 'KIMI_BASE_URL',
    modelEnv: 'KIMI_MODEL',
    defaultModel: 'moonshot-v1-8k',
    defaultBaseUrl: 'https://api.moonshot.cn',
    maxTokens: 4096,
  },
  {
    id: 'gpt',
    name: 'GPT / OpenAI',
    apiStyle: 'openai-compatible',
    keyEnv: 'GPT_API_KEY',
    baseUrlEnv: 'GPT_BASE_URL',
    modelEnv: 'GPT_MODEL',
    defaultModel: 'gpt-4o',
    defaultBaseUrl: 'https://api.openai.com',
    maxTokens: 16384,
  },
  {
    // 公司网关的第二个视觉模型：与 GPT-5-6-Luna-Standard 并存，供「分析素材」
    // 与「辅助 AI 设置」自由切换。种子行指向本机 LiteLLM，模型名必须与路由一致。
    id: 'deepseek',
    name: '公司 DeepSeek',
    apiStyle: 'openai-compatible',
    keyEnv: 'DEEPSEEK_API_KEY',
    baseUrlEnv: 'DEEPSEEK_BASE_URL',
    modelEnv: 'DEEPSEEK_MODEL',
    defaultModel: COMPANY_DEEPSEEK_FLASH_MODEL,
    defaultBaseUrl: companyGatewayBaseUrl(),
    maxTokens: 16384,
  },
];

function clean(value: string | null | undefined): string {
  return (value || '').trim();
}

export function isConfiguredScriptProviderValue(value: string | null | undefined): boolean {
  const s = clean(value);
  return Boolean(s) && !['your_', 'xxx', 'placeholder', 'todo'].some((marker) =>
    s.toLowerCase().includes(marker)
  );
}

function enabledValue(value: number | boolean | null | undefined): boolean {
  if (value === undefined || value === null) return true;
  return typeof value === 'boolean' ? value : value === 1;
}

/** Unlike enabledValue, this defaults to false — supportsVision's DB column default is 0. */
function supportsVisionValue(value: number | boolean | null | undefined): boolean {
  if (value === undefined || value === null) return false;
  return typeof value === 'boolean' ? value : value === 1;
}

function executionScopeValue(value: string | null | undefined): ProviderExecutionScope {
  return value === 'company' ? 'company' : 'external';
}

export function resolveScriptProviderRuntimeConfig(
  defaults: ProviderConfig,
  dbConfig: ScriptProviderDbConfig | undefined,
  _env: EnvMap = process.env
): ScriptProviderRuntimeConfig {
  void _env;
  const baseUrl = clean(dbConfig?.baseUrl) || defaults.defaultBaseUrl;
  const apiKey = clean(dbConfig?.apiKey);
  const model = clean(dbConfig?.model) || defaults.defaultModel;
  const type = clean(dbConfig?.type);
  const apiStyle = dbConfig?.apiStyle || defaults.apiStyle;
  const maxTokens = Number(dbConfig?.maxTokens || defaults.maxTokens);
  const enabled = enabledValue(dbConfig?.enabled);
  const supportsVision = supportsVisionValue(dbConfig?.supportsVision);
  const visionCostPerRequest = Math.max(0, Number(dbConfig?.visionCostPerRequest || 0));
  const executionScope = executionScopeValue(dbConfig?.executionScope);
  const missing: string[] = [];

  if (!isConfiguredScriptProviderValue(baseUrl)) missing.push('Base URL');
  if (!isConfiguredScriptProviderValue(apiKey)) missing.push('API Key');
  if (!isConfiguredScriptProviderValue(model)) missing.push('模型');

  return {
    id: defaults.id,
    name: defaults.name,
    type,
    apiStyle,
    baseUrl,
    apiKey,
    model,
    maxTokens,
    enabled,
    configured: enabled && missing.length === 0,
    missing,
    hasApiKey: isConfiguredScriptProviderValue(apiKey),
    supportsVision,
    visionCostPerRequest,
    executionScope,
  };
}

export function toScriptProviderMeta(runtime: ScriptProviderRuntimeConfig): ProviderMeta {
  return {
    id: runtime.id,
    name: runtime.name,
    model: runtime.model,
    baseUrl: runtime.baseUrl,
    type: runtime.type || '',
    configured: runtime.configured,
    apiStyle: runtime.apiStyle,
    supportsVision: runtime.supportsVision,
    category: 'script',
    enabled: runtime.enabled ? 1 : 0,
    hasApiKey: runtime.hasApiKey,
    missing: runtime.missing,
    maxTokens: usesGatewayOutputLimit(runtime) ? undefined : runtime.maxTokens,
    visionCostPerRequest: runtime.visionCostPerRequest,
    executionScope: runtime.executionScope,
  };
}
