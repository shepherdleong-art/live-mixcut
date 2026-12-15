export const MANUAL_SCRIPT_MAX_ROWS = 10_000;

export interface ManualScriptDraftRow {
  key: string;
  title: string;
  bodyText: string;
}

export interface TwoColumnScriptInput {
  title: string;
  bodyText: string;
}

export type ManualScriptStatus = 'blank' | 'missing_title' | 'missing_body' | 'complete';

export function manualScriptStatus(row: { title: string; bodyText: string }): ManualScriptStatus {
  const hasTitle = Boolean(row.title.trim());
  const hasBody = Boolean(row.bodyText.trim());
  if (!hasTitle && !hasBody) return 'blank';
  if (!hasTitle) return 'missing_title';
  if (!hasBody) return 'missing_body';
  return 'complete';
}

export function isManualScriptBlank(row: { title: string; bodyText: string }): boolean {
  return manualScriptStatus(row) === 'blank';
}

/**
 * 解析从 Excel 相邻两列复制的 TSV。
 *
 * 保留单元格内换行、空段、制表符和普通引号；跨行单元格按 Excel 剪贴板规则
 * 用双引号包围、内部双引号成对。格式不明确时整次拒绝，返回异常而不猜测分篇。
 */
export function parseTwoColumnScripts(
  raw: string,
  options: { skipHeader?: boolean } = {},
): TwoColumnScriptInput[] {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const records: TwoColumnScriptInput[] = [];
  let fields: string[] = [];
  let field = '';
  let inQuotes = false;
  let afterQuote = false;

  const finishRow = () => {
    fields.push(field);
    field = '';
    inQuotes = false;
    afterQuote = false;
    const current = fields;
    fields = [];
    if (current.every(value => !value.trim())) return;
    if (current.length !== 2) {
      throw new Error(`第 ${records.length + 1} 条格式有误：识别到 ${current.length} 列，请只复制相邻的标题和文案两列。`);
    }
    if (current[0]!.includes('\n')) {
      throw new Error(`第 ${records.length + 1} 条的标题包含换行，请保持标题单行。`);
    }
    records.push({ title: current[0]!, bodyText: current[1]! });
  };

  for (let index = 0; index <= text.length; index += 1) {
    const char = text[index];
    if (inQuotes) {
      if (char === undefined) throw new Error('有未闭合的引号，请重新从 Excel 复制相邻两列。');
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
          afterQuote = true;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (afterQuote) {
      if (char === '\t') {
        fields.push(field);
        field = '';
        afterQuote = false;
      } else if (char === '\n') {
        finishRow();
      } else if (char === undefined) {
        finishRow();
      } else {
        throw new Error('引号后有多余内容，请核对是否只复制了相邻两列。');
      }
      continue;
    }
    if (char === undefined) {
      if (field.length > 0 || fields.length > 0) finishRow();
      break;
    }
    if (char === '"' && field.length === 0) {
      inQuotes = true;
    } else if (char === '\t') {
      fields.push(field);
      field = '';
    } else if (char === '\n') {
      finishRow();
    } else {
      field += char;
    }
  }

  if (!records.length) {
    throw new Error('没有识别到可填入的脚本，请从 Excel 复制相邻的标题和文案两列，或改用逐篇粘贴、XLSX 导入。');
  }
  if (options.skipHeader) {
    records.shift();
    if (!records.length) {
      throw new Error('跳过表头后没有可填入的脚本，请确认是否勾选了表头。');
    }
  }
  return records;
}

/**
 * 调整本次条数：增加只补空稿；减少只从末尾移除空稿，任何有内容的稿都保留。
 */
export function resizeManualDrafts<T extends ManualScriptDraftRow>(
  rows: readonly T[],
  target: number,
  createBlank: () => T,
): T[] {
  if (!Number.isSafeInteger(target) || target < 1 || target > MANUAL_SCRIPT_MAX_ROWS) {
    throw new Error(`请输入 1 至 ${MANUAL_SCRIPT_MAX_ROWS.toLocaleString('en-US')} 的整数`);
  }
  const next = [...rows];
  if (target < next.length) {
    let removeCount = next.length - target;
    for (let index = next.length - 1; index >= 0 && removeCount > 0; index -= 1) {
      if (!isManualScriptBlank(next[index]!)) continue;
      next.splice(index, 1);
      removeCount -= 1;
    }
  }
  while (next.length < target) next.push(createBlank());
  if (!next.length) next.push(createBlank());
  return next;
}

/**
 * 两列粘贴只填空白稿位，按顺序保留已填稿；空白稿位不够时自动追加新行。
 */
export function fillBlankManualSlots<T extends ManualScriptDraftRow>(
  rows: readonly T[],
  incoming: readonly TwoColumnScriptInput[],
  createBlank: () => T,
): { rows: T[]; firstFilledIndex: number } {
  const next = [...rows];
  let cursor = 0;
  let firstFilledIndex = -1;
  for (const item of incoming) {
    while (cursor < next.length && !isManualScriptBlank(next[cursor]!)) cursor += 1;
    if (firstFilledIndex < 0) firstFilledIndex = cursor;
    const filled = { ...createBlank(), title: item.title, bodyText: item.bodyText };
    if (cursor < next.length) next[cursor] = filled;
    else next.push(filled);
    cursor += 1;
  }
  return { rows: next, firstFilledIndex };
}
