/**
 * Semantic version of the binding-level Luna final decision.
 *
 * `luna-boundary-facts/1` is the persisted fact schema. This method identifies
 * the prompt, parser and deterministic decision semantics that produced those
 * facts, so older complete-looking rows must not feed new generation.
 */
export const CURRENT_LUNA_FINAL_METHOD = 'formula-luna-binding-final/6' as const;

export function isCurrentLunaFinalMethod(value: unknown): boolean {
  return value === CURRENT_LUNA_FINAL_METHOD;
}

export function lunaFinalMethodIssue(value: unknown): string | null {
  if (isCurrentLunaFinalMethod(value)) return null;
  const actual = typeof value === 'string' && value.trim() ? value : '缺失';
  return `Luna 最终方法 ${actual} 不是当前版本 ${CURRENT_LUNA_FINAL_METHOD}；需重新分析或使用人工有效片段`;
}
