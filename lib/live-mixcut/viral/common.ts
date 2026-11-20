/**
 * 爆文脚本相关模块共用的小工具：JSON 解析、模型身份、自然排序、配镜时长换算。
 *
 * 纯函数、不读库、不碰文件；planner / review / review-edit / schedule / copy-run 共用，
 * 避免同一个小逻辑在多个文件里各写一份。
 */
import { VIRAL_CHARS_PER_SEC, type ViralMaterialItem } from './planner-types.ts';
import { isViralPlatformUsable, type ViralPlatform } from './platforms.ts';

export function voiceLineText(item: ViralMaterialItem): string | null {
  const text = item.voiceReference?.text ?? item.voLine;
  return typeof text === 'string' && text.trim() ? text.trim() : null;
}

export function platformVoiceLines(materials: readonly ViralMaterialItem[], platform: ViralPlatform): string[] {
  const lines = new Set<string>();
  for (const item of materials) {
    if (!item.voiceOver || !isViralPlatformUsable(item.platforms, platform)) continue;
    const line = voiceLineText(item);
    if (line) lines.add(line);
  }
  return [...lines];
}

/** 安全解析 JSON：空值、坏值都退回 fallback。 */
export function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    const parsed = JSON.parse(value);
    return (parsed ?? fallback) as T;
  } catch {
    return fallback;
  }
}

/** 模型身份：文本模型、看图模型、配镜模型都用同一形状。 */
export interface ViralModelIdentity {
  id: string;
  name: string;
  model: string;
}

export function modelIdentityOf(model: Pick<ViralModelIdentity, 'id' | 'name' | 'model'>): ViralModelIdentity {
  return { id: model.id, name: model.name, model: model.model };
}

/** 按编号里的数字自然排序（G2 在 G10 前面），结果稳定可复现。 */
export function naturalCompare(left: string, right: string): number {
  if (left === right) return 0;
  const result = left.localeCompare(right, 'en', { numeric: true, sensitivity: 'base' });
  return result !== 0 ? result : left < right ? -1 : 1;
}

/** 保留一位小数。 */
export const round1 = (value: number): number => Math.round(value * 10) / 10;

/** 配音估算的字数口径：汉字、字母、数字才算。 */
export const charCount = (text: string): number =>
  (String(text).normalize('NFKC').match(/[一-鿿A-Za-z0-9]/g) ?? []).length;

/** 配音估算时长（秒）；配镜和审表都用这个口径。 */
export const estimateSeconds = (text: string): number => round1(charCount(text) / VIRAL_CHARS_PER_SEC);

/** 素材有效片段时长（秒）；不知道时返回 null。 */
export function usableSecondsOf(item: { usableInUs: number | null; usableOutUs: number | null }): number | null {
  if (item.usableInUs !== null && item.usableOutUs !== null && item.usableOutUs > item.usableInUs) {
    return round1((item.usableOutUs - item.usableInUs) / 1_000_000);
  }
  if (item.usableOutUs !== null && item.usableOutUs > 0) return round1(item.usableOutUs / 1_000_000);
  return null;
}
