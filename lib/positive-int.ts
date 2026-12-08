/**
 * 配置里常见的一类解析：只接受正安全整数，否则回退，并夹到上限。
 *
 * 放在独立模块里共用，避免每个限流/解码模块各写一份不一致的实现。
 */
export function positiveInt(value: unknown, fallback: number, cap: number): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return fallback;
  return Math.min(cap, parsed);
}
