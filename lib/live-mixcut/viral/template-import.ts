import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import { BatchDomainError } from '../errors.ts';
import { FORMULA_WORKBOOK_LIMITS, validateFormulaWorkbookBudget } from '../formula/workbook-budget.ts';

/**
 * 爆文模板表（xlsx）的解析与判定 —— 从 creative studio 搬过来的导入规则，
 * 运行时不读 creative studio 的任何数据或代码。
 *
 * 表契约（按语义表头匹配，不按列号）：
 *   脚本编号、类目、子类目、模板名称、标题、参考文案、结构拆解、结构摘要
 * 列名沿用 creative studio 的写法与别名（子类、名称、文案等）。
 *
 * 判定规则来自 creative studio 的导入报告，保证同一份用户表的数字一致：
 * - 不可用（unusable）：参考文案是占位词、是空的，或正文只是语气词；
 * - 待检查（needs_check）：正文疑似歌词/背景音（creative studio 里的 review）；
 * - 其余可用（usable）。
 * 每条不可用/待检查都写明原因，报告里逐条列出。
 */

/** 可用的默认段落结构：源表没写结构时用它，与 creative studio 一致。 */
export const VIRAL_TEMPLATE_DEFAULT_STRUCTURE = '钩子>痛点>卖点>逼单';

/** 模板状态；表约束只允许这三种。 */
export type ViralTemplateStatus = 'usable' | 'unusable' | 'needs_check';

/** 单条模板的解析结果（还未落库，sourceRow 是源表行号）。 */
export interface ViralTemplateParsedEntry {
  sourceRow: number;
  sourceTemplateId: string;
  scriptCode: string;
  category: string;
  subCategory: string;
  name: string;
  title: string;
  refText: string;
  structureText: string;
  structureSummary: string;
  /** 模板内容指纹：文风分析缓存按它 + 模型身份读写。 */
  contentFingerprint: string;
  status: ViralTemplateStatus;
  statusReason: string;
}

export interface ViralTemplateImportIssue {
  code: string;
  message: string;
}

export interface ViralTemplateImportReport {
  /** 主表名（没有主表时为空串，并置 mergedCategorySheets=true）。 */
  sheetName: string;
  /** 各工作表贡献的条目数（合并分类表时用于说明来源）。 */
  sheetCounts: Record<string, number>;
  mergedCategorySheets: boolean;
  totalRows: number;
  usableRows: number;
  unusableRows: number;
  needsCheckRows: number;
  statusCounts: { usable: number; unusable: number; needs_check: number };
  issues: ViralTemplateImportIssue[];
}

export interface ViralTemplateParseResult {
  entries: ViralTemplateParsedEntry[];
  report: ViralTemplateImportReport;
}

/**
 * 模板表的预算：xlsx 容器校验（大小、解压体积、行列数、宏/外链、压缩结构）复用
 * 脚本表导入的 workbook-budget；这里只补一个合并多张分类表时的条目总数上限。
 */
export const VIRAL_TEMPLATE_LIMITS = {
  bytes: FORMULA_WORKBOOK_LIMITS.bytes,
  rowsPerSheet: FORMULA_WORKBOOK_LIMITS.rows,
  columns: FORMULA_WORKBOOK_LIMITS.columns,
  entries: 20000,
} as const;

/** 主表名：优先只读「全部模板」，避免和分类副本双倍导入。 */
const MAIN_SHEET_NAME = '全部模板';

/** 表头别名；匹配时去掉空格后要求完全相等，避免「标题」误配「标题优化建议」这类列。 */
const HEADER_ALIASES: Record<string, string[]> = {
  scriptCode: ['脚本编号', '脚本号', '编号'],
  category: ['类目', '品类'],
  subCategory: ['子类目', '子类'],
  name: ['模板名称', '名称'],
  title: ['标题'],
  refText: ['参考文案', '文案', '参考文本'],
  structureRaw: ['结构拆解', '结构'],
  structureSummary: ['结构摘要'],
  templateId: ['模板ID', '模板 Id', '模板id'],
};

type HeaderKey = keyof typeof HEADER_ALIASES;

/** 判定时可用的占位词（归一化后完全匹配才算，避免误伤「无主灯设计」这类正常内容）。 */
const PLACEHOLDER_EXACT = new Set(['测试文本', '测试', 'test', '无', '暂无', '占位', 'todo', '待定', 'na', 'n/a']);

/** 疑似歌词/背景音的叠音拟声词；只进待检查，不直接判不可用。 */
const REPEATED_VOCAL = /[呜喔哈嘿哼呐]{2,}/u;
/** 后面紧接完整口播的两字笑声属于口语停顿，例如「嘿嘿，我没告诉他」。 */
const SPOKEN_LAUGH = /(^|[\s。！？!?])(?:嘿嘿|哈哈)[，,]\s*(?=\p{Script=Han}{4})/gu;

/** 单元格转文本：兼容 exceljs 的富文本、公式结果、超链接文本与空对象。 */
export function viralTemplateCellText(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    if (Array.isArray(record.richText)) {
      return record.richText
        .map((run) => (run && typeof run === 'object' && (run as { text?: unknown }).text != null
          ? String((run as { text?: unknown }).text) : ''))
        .join('');
    }
    if (typeof record.text === 'string') return record.text;
    if (typeof record.result === 'string') return record.result;
    if (Object.keys(record).length === 0) return '';
  }
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  return String(value);
}

function normalizeCell(value: unknown): string {
  return viralTemplateCellText(value).normalize('NFKC').trim().replace(/\s+/g, ' ');
}

/** 参考文案正文：源表常写成「标题：xxx\n正文：yyy」；没有正文前缀时整体即正文。 */
export function viralTemplateBodyText(refText: string): string {
  const text = String(refText ?? '').trim();
  const match = text.match(/正文[：:]\s*([\s\S]*)$/);
  if (match) return match[1].trim();
  return text;
}

/**
 * 判定一条参考文案：可用 / 不可用 / 待检查，并给出中文原因。
 * 纯函数，不依赖工作簿与数据库，测试可直接调用。
 */
export function classifyViralTemplate(refText: string): { status: ViralTemplateStatus; reason: string } {
  const raw = String(refText ?? '');
  const normalizedAll = normalizeCell(raw).replace(/\s+/g, '').toLowerCase();
  // 空文案没有改写参照，单独给原因（与占位词的「占位内容」区分）。
  if (!normalizedAll) {
    return { status: 'unusable', reason: '参考文案为空，无法用于改写' };
  }
  if (PLACEHOLDER_EXACT.has(normalizedAll)) {
    return { status: 'unusable', reason: '参考文案为占位内容（无有效文案）' };
  }
  const body = viralTemplateBodyText(raw);
  const normalizedBody = body.replace(/[\s\p{P}]+/gu, '').toLowerCase();
  if (!normalizedBody || PLACEHOLDER_EXACT.has(normalizedBody)) {
    return { status: 'unusable', reason: '参考文案正文为占位内容（无有效正文）' };
  }
  // 纯语气词/单字重复（如「哎耶耶耶」）：去标点后字符种类 ≤2 且很短。
  if (normalizedBody.length <= 8 && new Set(Array.from(normalizedBody)).size <= 2) {
    return { status: 'unusable', reason: '参考文案正文为语气词占位（无有效信息）' };
  }
  if (REPEATED_VOCAL.test(body.replace(SPOKEN_LAUGH, '$1'))) {
    return { status: 'needs_check', reason: '正文疑似歌词/背景音内容，待人工检查' };
  }
  return { status: 'usable', reason: '' };
}

/**
 * 模板内容指纹：只算内容字段，不算行号、来源文件与状态，
 * 这样同一模板在不同版本里指纹相同，文风分析可以跨版本复用。
 */
export function viralTemplateContentFingerprint(parts: {
  category: string;
  subCategory: string;
  name: string;
  title: string;
  refText: string;
  structureText: string;
  structureSummary: string;
}): string {
  return createHash('sha256').update([
    parts.category,
    parts.subCategory,
    parts.name,
    parts.title,
    parts.refText,
    parts.structureText,
    parts.structureSummary,
  ].join('\n')).digest('hex');
}

interface HeaderMatch {
  headerRow: number;
  columns: Partial<Record<HeaderKey, number>>;
}

/** 在前 5 行里找表头；要求认出「参考文案」，且至少认出 4 列模板字段。 */
function findHeader(sheet: ExcelJS.Worksheet): HeaderMatch | null {
  const lastCandidate = Math.min(5, sheet.rowCount);
  for (let rowNumber = 1; rowNumber <= lastCandidate; rowNumber += 1) {
    const columns: Partial<Record<HeaderKey, number>> = {};
    let hits = 0;
    sheet.getRow(rowNumber).eachCell((cell) => {
      const text = normalizeCell(cell.value).replace(/\s+/g, '');
      if (!text) return;
      for (const [key, aliases] of Object.entries(HEADER_ALIASES) as Array<[HeaderKey, string[]]>) {
        if (columns[key] !== undefined) continue;
        if (aliases.some((alias) => text === alias.replace(/\s+/g, ''))) {
          columns[key] = Number(cell.col);
          hits += 1;
        }
      }
    });
    if (columns.refText !== undefined && hits >= 4) return { headerRow: rowNumber, columns };
  }
  return null;
}

function readRow(sheet: ExcelJS.Worksheet, rowNumber: number, columns: Partial<Record<HeaderKey, number>>, key: HeaderKey): string {
  const column = columns[key];
  if (column === undefined) return '';
  return normalizeCell(sheet.getRow(rowNumber).getCell(column).value);
}

interface SheetParseResult {
  sheetName: string;
  entries: ViralTemplateParsedEntry[];
}

function parseSheet(sheet: ExcelJS.Worksheet, header: HeaderMatch): SheetParseResult {
  if (sheet.rowCount > VIRAL_TEMPLATE_LIMITS.rowsPerSheet) {
    throw new BatchDomainError('invalid_input', `工作表「${sheet.name}」超过 ${VIRAL_TEMPLATE_LIMITS.rowsPerSheet} 行，请拆分后再导入`);
  }
  const entries: ViralTemplateParsedEntry[] = [];
  for (let rowNumber = header.headerRow + 1; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const sourceTemplateId = readRow(sheet, rowNumber, header.columns, 'templateId');
    const refText = readRow(sheet, rowNumber, header.columns, 'refText');
    // 无模板 ID 且无文案的行是分隔/空白行，不生成条目（与 creative studio 一致）。
    if (!sourceTemplateId && !refText) continue;
    const structureRaw = readRow(sheet, rowNumber, header.columns, 'structureRaw');
    const structureSummary = readRow(sheet, rowNumber, header.columns, 'structureSummary');
    // 结构拆解优先；没写就退回结构摘要；两者都空时用默认段落结构（与 creative studio 一致）。
    const structureText = structureRaw || structureSummary || VIRAL_TEMPLATE_DEFAULT_STRUCTURE;
    const category = readRow(sheet, rowNumber, header.columns, 'category');
    const subCategory = readRow(sheet, rowNumber, header.columns, 'subCategory');
    const name = readRow(sheet, rowNumber, header.columns, 'name');
    const title = readRow(sheet, rowNumber, header.columns, 'title');
    const scriptCode = readRow(sheet, rowNumber, header.columns, 'scriptCode');
    const classified = classifyViralTemplate(refText);
    entries.push({
      sourceRow: rowNumber,
      sourceTemplateId,
      scriptCode,
      category,
      subCategory,
      name,
      title,
      refText,
      structureText,
      structureSummary,
      contentFingerprint: viralTemplateContentFingerprint({
        category, subCategory, name, title, refText, structureText, structureSummary,
      }),
      status: classified.status,
      statusReason: classified.reason,
    });
  }
  return { sheetName: sheet.name, entries };
}

function emptyReport(issues: ViralTemplateImportIssue[]): ViralTemplateImportReport {
  return {
    sheetName: '', sheetCounts: {}, mergedCategorySheets: false,
    totalRows: 0, usableRows: 0, unusableRows: 0, needsCheckRows: 0,
    statusCounts: { usable: 0, unusable: 0, needs_check: 0 },
    issues,
  };
}

/**
 * 解析整本工作簿：优先「全部模板」主表；主表缺失时合并其它分类表并按模板 ID 去重。
 * 缺模板 ID 的行按内容指纹生成可重复标识，并在报告里说明来源。
 */
export async function parseViralTemplateWorkbook(bytes: Buffer): Promise<ViralTemplateParseResult> {
  assertViralTemplateXlsx(bytes);
  const workbook = new ExcelJS.Workbook();
  type LoadInput = Parameters<ExcelJS.Workbook['xlsx']['load']>[0];
  try {
    await workbook.xlsx.load(bytes as unknown as LoadInput);
  } catch {
    throw new BatchDomainError('invalid_input', '无法读取这份 xlsx，请确认文件没有损坏或加密');
  }

  const parseable: Array<{ sheet: ExcelJS.Worksheet; header: HeaderMatch }> = [];
  for (const sheet of workbook.worksheets) {
    if (!sheet.rowCount) continue;
    const header = findHeader(sheet);
    if (header) parseable.push({ sheet, header });
  }
  if (parseable.length === 0) {
    return {
      entries: [],
      report: emptyReport([{ code: 'viral_template_sheet_missing', message: '未找到含「参考文案」等模板列的工作表，请检查表头' }]),
    };
  }

  const issues: ViralTemplateImportIssue[] = [];
  const sheetCounts: Record<string, number> = {};
  let mergedCategorySheets = false;
  let entries: ViralTemplateParsedEntry[] = [];

  const main = parseable.find((item) => item.sheet.name === MAIN_SHEET_NAME);
  if (main) {
    const parsed = parseSheet(main.sheet, main.header);
    entries = parsed.entries;
    sheetCounts[parsed.sheetName] = parsed.entries.length;
  } else {
    mergedCategorySheets = true;
    const byId = new Map<string, ViralTemplateParsedEntry>();
    for (const item of parseable) {
      const parsed = parseSheet(item.sheet, item.header);
      let contributed = 0;
      for (const entry of parsed.entries) {
        const key = entry.sourceTemplateId || `content:${entry.contentFingerprint.slice(0, 16)}`;
        if (byId.has(key)) continue;
        byId.set(key, entry);
        contributed += 1;
      }
      sheetCounts[parsed.sheetName] = contributed;
    }
    entries = [...byId.values()];
    if (entries.length) {
      issues.push({
        code: 'main_sheet_missing',
        message: `未找到「${MAIN_SHEET_NAME}」主表，已合并 ${parseable.length} 个分类表并按模板 ID 去重`,
      });
    }
  }

  if (entries.length > VIRAL_TEMPLATE_LIMITS.entries) {
    throw new BatchDomainError('invalid_input', `模板条目超过 ${VIRAL_TEMPLATE_LIMITS.entries} 条，请拆分后再导入`);
  }

  // 缺模板 ID：生成可重复的内容标识并显式记录，不静默造身份。
  let missingId = 0;
  for (const entry of entries) {
    if (entry.sourceTemplateId) continue;
    missingId += 1;
    entry.sourceTemplateId = `content:${entry.contentFingerprint.slice(0, 16)}`;
  }
  if (missingId > 0) {
    issues.push({ code: 'template_id_missing', message: `共 ${missingId} 行缺少模板 ID，已按内容指纹生成可重复标识` });
  }

  // 同一模板 ID 重复：保留首行并报告（防御非预期源表）。
  const seenIds = new Set<string>();
  const deduped: ViralTemplateParsedEntry[] = [];
  for (const entry of entries) {
    if (seenIds.has(entry.sourceTemplateId)) {
      issues.push({ code: 'duplicate_template_id', message: `模板 ID ${entry.sourceTemplateId}（第 ${entry.sourceRow} 行）与前行重复，已保留首行` });
      continue;
    }
    seenIds.add(entry.sourceTemplateId);
    deduped.push(entry);
  }

  // 不同 ID 但参考文案完全相同：只提示，不静默合并。
  const seenText = new Map<string, ViralTemplateParsedEntry>();
  for (const entry of deduped) {
    const textKey = createHash('sha256').update(normalizeCell(entry.refText).replace(/\s+/g, '')).digest('hex');
    const prior = seenText.get(textKey);
    if (prior) {
      issues.push({
        code: 'duplicate_text',
        message: `模板「${entry.name || entry.sourceTemplateId}」（第 ${entry.sourceRow} 行）与「${prior.name || prior.sourceTemplateId}」（第 ${prior.sourceRow} 行）参考文案完全相同，已分别保留`,
      });
      continue;
    }
    seenText.set(textKey, entry);
  }

  const statusCounts = { usable: 0, unusable: 0, needs_check: 0 };
  for (const entry of deduped) {
    statusCounts[entry.status] += 1;
    if (entry.status === 'usable') continue;
    issues.push({
      code: entry.status === 'unusable' ? 'entry_unusable' : 'entry_needs_check',
      message: `「${entry.name || entry.title || entry.sourceTemplateId}」（第 ${entry.sourceRow} 行）：${entry.statusReason}`,
    });
  }

  const report: ViralTemplateImportReport = {
    sheetName: main ? main.sheet.name : '',
    sheetCounts,
    mergedCategorySheets,
    totalRows: deduped.length,
    usableRows: statusCounts.usable,
    unusableRows: statusCounts.unusable,
    needsCheckRows: statusCounts.needs_check,
    statusCounts,
    issues,
  };
  return { entries: deduped, report };
}

/**
 * 校验上传内容：复用脚本表导入的 XLSX 预算校验（ZIP 结构、10 MiB、解压 100 MiB、
 * 10,000 行 / 50 列、拒绝宏和外部链接），再把错误统一成可展示的导入错误。
 */
export function assertViralTemplateXlsx(bytes: Buffer): void {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
    throw new BatchDomainError('invalid_input', '上传内容为空，请选择爆文模板表');
  }
  try {
    validateFormulaWorkbookBudget(bytes);
  } catch (error) {
    throw new BatchDomainError('invalid_input',
      error instanceof Error ? error.message : 'XLSX 文件无法导入，请另存为 .xlsx 后重试');
  }
}
