export type FormulaScriptOrigin = 'formula_table' | 'ai_script' | 'manuscript';

export const FORMULA_SCRIPT_TEXT_MAX = 65_536;

export interface FormulaScriptContractFields {
  scriptId: string;
  origin: FormulaScriptOrigin;
  requiresLineMatching: boolean;
  title?: string;
  displayTitle: string;
}

export interface FormulaManuscriptFields {
  title: string;
  bodyText: string;
}

export function isFormulaScriptOrigin(value: unknown): value is FormulaScriptOrigin {
  return value === 'formula_table' || value === 'ai_script' || value === 'manuscript';
}

export function formulaScriptDefaultRequiresLineMatching(origin: FormulaScriptOrigin): boolean {
  return origin === 'ai_script' || origin === 'manuscript';
}

/** 新稿与 AI 稿逐句配镜；旧编号公式稿保留人工顺序。缺字段的历史稿按来源默认值读取。 */
export function formulaScriptRequiresLineMatching(
  value: { requiresLineMatching?: boolean; origin?: FormulaScriptOrigin },
): boolean {
  if (typeof value.requiresLineMatching === 'boolean') return value.requiresLineMatching;
  return formulaScriptDefaultRequiresLineMatching(value.origin ?? 'formula_table');
}

/** AI 确认稿每行固定 1 份；手写稿和旧公式稿不受此限制。 */
export function formulaScriptFixedCopiesOne(script: { origin?: FormulaScriptOrigin | null }): boolean {
  return script.origin === 'ai_script';
}

export function normalizeFormulaManuscriptText(value: unknown, field: '标题' | '正文'): string {
  if (typeof value !== 'string') throw new Error(`${field}格式不正确`);
  const normalized = value.replace(/\r\n?/g, '\n');
  if (!normalized.trim()) throw new Error(`${field}不能为空`);
  if (normalized.length > FORMULA_SCRIPT_TEXT_MAX) {
    throw new Error(`${field}超过 ${FORMULA_SCRIPT_TEXT_MAX.toLocaleString('en-US')} 字，请缩短后保存`);
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(normalized)) {
    throw new Error(`${field}里有不能保存的控制字符`);
  }
  return normalized;
}

/** 旧公式稿和 AI 稿的独立标题可留空；留空时显示回退正文首句。 */
export function normalizeFormulaScriptTitle(value: unknown): string | undefined {
  if (typeof value !== 'string') throw new Error('标题格式不正确');
  const normalized = value.replace(/\r\n?/g, '\n');
  if (normalized.length > FORMULA_SCRIPT_TEXT_MAX) {
    throw new Error(`标题超过 ${FORMULA_SCRIPT_TEXT_MAX.toLocaleString('en-US')} 字，请缩短后保存`);
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(normalized)) {
    throw new Error('标题里有不能保存的控制字符');
  }
  return normalized.trim() ? normalized : undefined;
}

export function normalizeFormulaManuscriptInput(value: unknown): FormulaManuscriptFields {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('脚本成稿格式不正确');
  const input = value as Record<string, unknown>;
  return {
    title: normalizeFormulaManuscriptText(input.title, '标题'),
    bodyText: normalizeFormulaManuscriptText(input.bodyText, '正文'),
  };
}

export function formulaScriptDisplayTitle(value: { title?: string | null; bodyText: string }): string {
  if (typeof value.title === 'string' && value.title.trim()) return value.title;
  const firstLine = value.bodyText.split(/\r\n?|\n/).map(line => line.trim()).find(Boolean);
  return firstLine ?? '（空文案）';
}

export function normalizeFormulaScriptRow<T extends { key: string; bodyText: string }>(
  row: T & Partial<FormulaScriptContractFields>,
  fallback: { origin?: FormulaScriptOrigin; requiresLineMatching?: boolean } = {},
): T & FormulaScriptContractFields {
  const origin = isFormulaScriptOrigin(row.origin) ? row.origin : fallback.origin ?? 'formula_table';
  const requiresLineMatching = typeof row.requiresLineMatching === 'boolean'
    ? row.requiresLineMatching
    : fallback.requiresLineMatching ?? formulaScriptDefaultRequiresLineMatching(origin);
  const scriptId = typeof row.scriptId === 'string' && row.scriptId ? row.scriptId : row.key;
  const title = typeof row.title === 'string' && row.title.trim() ? row.title : undefined;
  const normalized = {
    ...row,
    scriptId,
    origin,
    requiresLineMatching,
    displayTitle: formulaScriptDisplayTitle({ title, bodyText: row.bodyText }),
  } as T & FormulaScriptContractFields;
  if (title === undefined) delete normalized.title;
  else normalized.title = title;
  return normalized;
}

export function allocateFormulaScriptNumbers(usedNumbers: Iterable<string>, count: number): string[] {
  if (!Number.isSafeInteger(count) || count < 0) throw new Error('脚本条数须为非负整数');
  const used = new Set([...usedNumbers].map(value => value.trim()));
  let next = 1;
  for (const value of used) {
    if (!/^[1-9][0-9]*$/.test(value)) continue;
    const number = Number(value);
    if (Number.isSafeInteger(number) && number >= next) next = number + 1;
  }
  const allocated: string[] = [];
  // 旧六列表允许最大安全整数。越过上限后从最小空号继续，避免浮点加一停滞。
  if (next > Number.MAX_SAFE_INTEGER - count + 1) next = 1;
  while (allocated.length < count) {
    if (!used.has(String(next))) {
      allocated.push(String(next));
      used.add(String(next));
    }
    next += 1;
  }
  return allocated;
}
