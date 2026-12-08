/**
 * 画面理解模型的单次请求图片容量。
 *
 * Luna 边界阶段与素材宫格分析共用同一份按模型名查表的声明：
 * 公司网关视觉模型声明动作分析的 50 张上限；未列出的模型按保守上限兜底
 * （缺省不能被当作无限容量）。宫格路径只发 1～2 张图，真正起作用的是
 * 编码字节上限，但两个上限都由这里统一提供，避免两处各写一份表。
 */
import { VIDEO_ACTION_MAX_FRAMES } from './adapters/video-analysis-prompt.ts';

/** 未声明容量的模型使用保守的单次请求图片上限。 */
export const VISION_CONSERVATIVE_MAX_IMAGES = 60;
export const VISION_CONSERVATIVE_MAX_ENCODED_BYTES = 20 * 1024 * 1024;

export interface VisionImageCapacity {
  maxImages: number;
  maxEncodedBytes: number;
}

/** 模型名归一：NFKC + 小写 + 分隔符折叠，用于身份与容量查表（不改变配置值本身）。 */
export function canonicalProviderModel(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase()
    .replace(/[\s._:/]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
}

/**
 * 已声明动作分析图片容量的公司网关视觉模型（归一后的小写名）。
 * 不再只认 `id === 'gpt'` + Luna 的单一模型：DeepSeek 走同一个本机网关，
 * 同样按动作分析的 50 张上限声明；未列出的模型返回 null 走保守兜底。
 */
const DECLARED_ACTION_IMAGE_LIMIT_MODELS: ReadonlySet<string> = new Set([
  'gpt-5-6-luna-standard',
  'deepseek-v4-1-flash-openai',
]);

/** 供应商声明的动作分析图片上限；未声明（或非公司网关）时返回 null。 */
export function declaredVisionActionImageLimit(input: {
  model: string;
  executionScope: string;
}): number | null {
  if (input.executionScope !== 'company') return null;
  return DECLARED_ACTION_IMAGE_LIMIT_MODELS.has(canonicalProviderModel(input.model))
    ? VIDEO_ACTION_MAX_FRAMES : null;
}

/** 模型本次实际可用的图片容量：声明值优先，否则保守兜底。 */
export function resolveVisionImageCapacity(input: {
  model: string;
  executionScope: string;
}): VisionImageCapacity {
  return {
    maxImages: declaredVisionActionImageLimit(input) ?? VISION_CONSERVATIVE_MAX_IMAGES,
    maxEncodedBytes: VISION_CONSERVATIVE_MAX_ENCODED_BYTES,
  };
}
