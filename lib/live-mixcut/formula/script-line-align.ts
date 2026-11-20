/**
 * 全文改稿时把原句和原镜头对上（工单 07）。
 *
 * 纯函数，不读库、不调模型。按句子（换行或标点）对齐，不用字符差异比例
 * 单独决定换镜：只有「整句新增或换了卖点」才没有旧镜头；改错字、标点、
 * 空格和换行都保留原镜头；删句移去它的引用；移动的句子带着镜头一起走。
 */
export interface FormulaScriptLine {
  /** 稳定的行标识，用于保存和回读；新增行在保存时分配。 */
  id: string;
  text: string;
  /** 这一行引用的素材编号，按顺序；新句为空数组。 */
  codes: string[];
  /** 新增且还没有配镜。 */
  pendingShot?: boolean;
}

export interface FormulaScriptLineChange {
  kind: 'kept' | 'moved' | 'edited' | 'new' | 'deleted';
  text: string;
  /** 改稿前的行；新增为 null。 */
  previous: FormulaScriptLine | null;
}

export interface FormulaScriptLineAlignResult {
  lines: FormulaScriptLine[];
  changes: FormulaScriptLineChange[];
  deleted: FormulaScriptLine[];
}

const PUNCTUATION = /[\s\p{P}\p{S}]/gu;

export function lineKey(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(PUNCTUATION, '');
}

/** 允许的错字量：短句只认完全相同，长句按长度给 1–3 个字符。 */
function editLimit(length: number): number {
  if (length < 4) return 0;
  if (length < 10) return 1;
  if (length < 24) return 2;
  return 3;
}

function editDistance(left: string, right: string, limit: number): number {
  if (left === right) return 0;
  if (Math.abs(left.length - right.length) > limit) return limit + 1;
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let row = 1; row <= left.length; row += 1) {
    const current = [row];
    let rowMin = row;
    for (let column = 1; column <= right.length; column += 1) {
      current[column] = Math.min(previous[column]! + 1, current[column - 1]! + 1,
        previous[column - 1]! + Number(left[row - 1] !== right[column - 1]));
      rowMin = Math.min(rowMin, current[column]!);
    }
    if (rowMin > limit) return limit + 1;
    previous = current;
  }
  return previous[right.length]!;
}

/** 换行保留；一行里如果有多句，按标点切开再合并，阅读仍是一行。 */
function splitLines(text: string): string[] {
  return text.replace(/\r\n/g, '\n').split('\n');
}

function newLineId(prefix: string, index: number): string {
  return `${prefix}-${index + 1}`;
}

/**
 * 把改稿后的全文对齐到原行。
 *
 * 先按完全相同（忽略标点空白）对齐，再按错字容差对齐；都对不上的行，
 * 在原文里找它原来的位置：原位置还在就是移动，原位置没了就是新增。
 */
export function alignFormulaScriptLines(input: {
  previous: readonly FormulaScriptLine[];
  nextText: string;
  /** 新增行的 id 前缀，默认 `line`。 */
  idPrefix?: string;
}): FormulaScriptLineAlignResult {
  const texts = splitLines(input.nextText);
  const prefix = input.idPrefix ?? 'line';
  const remaining = input.previous.map((line, index) => ({ line, index, used: false }));
  const assigned = new Array<{ line: FormulaScriptLine; fragments?: FormulaScriptLine[]; change: FormulaScriptLineChange } | null>(texts.length).fill(null);
  const changes: FormulaScriptLineChange[] = [];

  // 第一轮：完全一致（只差标点、空格、全半角）。
  for (const [position, text] of texts.entries()) {
    const key = lineKey(text);
    if (!key) continue;
    const hit = remaining.find(candidate => !candidate.used && lineKey(candidate.line.text) === key);
    if (!hit) continue;
    hit.used = true;
    assigned[position] = { line: { ...hit.line, text }, change: { kind: 'kept', text, previous: hit.line } };
  }

  // 第二轮：错字、标点的小改；按编辑距离从近到远，避免短句抢走长句。
  const candidates: Array<{ position: number; index: number; distance: number; length: number }> = [];
  for (const [position, text] of texts.entries()) {
    if (assigned[position]) continue;
    const key = lineKey(text);
    if (!key) continue;
    for (const candidate of remaining) {
      if (candidate.used) continue;
      const previousKey = lineKey(candidate.line.text);
      if (!previousKey) continue;
      const limit = editLimit(Math.max(key.length, previousKey.length));
      const distance = editDistance(key, previousKey, limit);
      if (distance <= limit) candidates.push({ position, index: candidate.index, distance, length: key.length });
    }
  }
  candidates.sort((left, right) => left.distance - right.distance || right.length - left.length
    || left.position - right.position || left.index - right.index);
  for (const candidate of candidates) {
    if (assigned[candidate.position]) continue;
    const target = remaining.find(entry => entry.index === candidate.index)!;
    if (target.used) continue;
    target.used = true;
    assigned[candidate.position] = {
      line: { ...target.line, text: texts[candidate.position]! },
      change: { kind: 'edited', text: texts[candidate.position]!, previous: target.line },
    };
  }

  // 第三轮：一个阅读句原来被拆成多行（多段镜头）时，把相邻旧行合起来认。
  // 阅读时半句话要连起来；合并后仍保留每一段镜头，顺序不变。
  for (const [position, text] of texts.entries()) {
    if (assigned[position]) continue;
    const key = lineKey(text);
    if (!key) continue;
    const unused = remaining.filter(entry => !entry.used);
    let matched: typeof unused | null = null;
    for (let start = 0; start < unused.length && !matched; start += 1) {
      let joined = '';
      for (let end = start; end < unused.length; end += 1) {
        if (unused[end]!.index !== unused[start]!.index + (end - start)) break;
        joined += lineKey(unused[end]!.line.text);
        if (joined.length > key.length) break;
        if (joined === key) { matched = unused.slice(start, end + 1); break; }
      }
    }
    if (!matched) continue;
    for (const entry of matched) entry.used = true;
    const merged = matched.flatMap(entry => entry.line.codes);
    assigned[position] = {
      line: { id: matched[0]!.line.id, text, codes: merged },
      fragments: matched.some(entry => entry.line.pendingShot) ? matched.map(entry => entry.line) : undefined,
      change: { kind: 'edited', text, previous: matched[0]!.line },
    };
  }

  // 第四轮：剩下的是新增或无法识别的句子；旧镜头不能当成新句已经配好。
  const usedIds = new Set(input.previous.map(line => line.id));
  for (const [position, text] of texts.entries()) {
    if (assigned[position]) continue;
    let id = newLineId(prefix, position);
    for (let suffix = 2; usedIds.has(id); suffix += 1) id = `${newLineId(prefix, position)}-${suffix}`;
    usedIds.add(id);
    assigned[position] = {
      line: { id, text, codes: [], pendingShot: Boolean(lineKey(text)) },
      change: { kind: 'new', text, previous: null },
    };
  }

  const deleted = remaining.filter(entry => !entry.used).map(entry => entry.line);

  // 位置变了但句子还在：标成移动，让界面能说明「镜头跟着走」。
  const lines = assigned.flatMap(entry => entry!.fragments ?? [entry!.line]);
  const order = new Map(input.previous.map((line, index) => [line.id, index]));
  for (const [index, entry] of assigned.entries()) {
    if (!entry) continue;
    const previousIndex = entry.line.id ? order.get(entry.line.id) : undefined;
    if (entry.change.kind === 'kept' && entry.line.codes.length
      && previousIndex !== undefined && previousIndex !== index) {
      entry.change.kind = 'moved';
    }
    changes.push(entry.change);
  }
  for (const line of deleted) changes.push({ kind: 'deleted', text: line.text, previous: line });
  return { lines, changes, deleted };
}

/** 编号公式 = 各行镜头按新顺序拼接；新增行没有镜头时不占位。 */
export function formulaFromLines(lines: readonly FormulaScriptLine[]): { codes: string[]; formula: string } {
  const codes = lines.flatMap(line => line.codes);
  return { codes, formula: codes.map(code => `【${code}】`).join('') };
}
