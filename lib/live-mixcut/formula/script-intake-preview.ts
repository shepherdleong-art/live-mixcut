import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import { validateFormulaWorkbookBudget } from './workbook-budget.ts';

export type FormulaScriptPreviewMatch = 'exact' | 'normalized' | 'manual';

export interface FormulaScriptPreviewSelection {
  source: 'auto' | 'manual';
  sheetId: number;
  sheetName: string;
  headerRow: number;
  titleColumn: number;
  bodyColumn: number;
  titleHeader: string;
  bodyHeader: string;
  titleMatch: FormulaScriptPreviewMatch;
  bodyMatch: FormulaScriptPreviewMatch;
}

export interface FormulaScriptPreviewSample {
  row: number;
  title: string;
  bodyText: string;
}

export interface FormulaScriptPreviewIncompleteRow {
  sheetId: number;
  sheet: string;
  row: number;
  title: string;
  bodyText: string;
  /** 只含普通空单元格时可补齐；公式或错误值所在行只能明确跳过。 */
  fixable: boolean;
}

export interface FormulaScriptPreviewSheet {
  id: number;
  name: string;
  rowCount: number;
  columnCount: number;
  headerRows: number[];
  samples: Array<{
    row: number;
    cells: Array<{ column: number; text: string }>;
  }>;
}

export interface FormulaScriptPreviewSelectionInput {
  sheetId: number;
  headerRow: number;
  titleColumn: number;
  bodyColumn: number;
}

export interface FormulaScriptPreviewIssue {
  sheetId: number;
  sheet: string;
  row: number;
  column: number;
  field: 'title' | 'bodyText';
  code: 'missing_title' | 'missing_body' | 'formula' | 'error';
  message: string;
}

export interface FormulaScriptIntakePreview {
  fingerprint: string;
  status: 'ready' | 'selection_required';
  reason?: 'ambiguous' | 'no_match';
  selection: FormulaScriptPreviewSelection | null;
  candidates: FormulaScriptPreviewSelection[];
  sheets: FormulaScriptPreviewSheet[];
  samples: FormulaScriptPreviewSample[];
  /** 全部可导入行，供确认追加；界面只展示 samples 的前三条。 */
  importableRows: FormulaScriptPreviewSample[];
  /** 非空但不完整的原行，供界面按原行号补齐或跳过。 */
  incompleteRows: FormulaScriptPreviewIncompleteRow[];
  issues: FormulaScriptPreviewIssue[];
  matchCounts: {
    exact: number;
    normalized: number;
    manual: number;
  };
  counts: {
    importableRows: number;
    incompleteRows: number;
    emptyRowsSkipped: number;
    missingTitle: number;
    missingBody: number;
    formulaCells: number;
    errorCells: number;
  };
}

const TITLE_HEADERS = new Set(['标题', '视频标题', '发布标题']);
const BODY_HEADERS = new Set(['文案', '脚本文案', '口播文案', '正文']);

export function normalizeFormulaScriptHeader(value: string): string {
  return value.normalize('NFKC').replace(/[\r\n]/g, '').trim();
}

type WorkbookCellRead =
  | { kind: 'value'; text: string }
  | { kind: 'formula' }
  | { kind: 'error' };

function readWorkbookCell(cell: ExcelJS.Cell): WorkbookCellRead {
  const value = cell.value;
  if (cell.type === ExcelJS.ValueType.Formula || (value && typeof value === 'object'
    && ('formula' in value || 'sharedFormula' in value))) {
    return { kind: 'formula' };
  }
  if (cell.type === ExcelJS.ValueType.Error || (value && typeof value === 'object' && 'error' in value)) {
    return { kind: 'error' };
  }
  return { kind: 'value', text: cell.text };
}

function plainCellText(cell: ExcelJS.Cell): string | null {
  const read = readWorkbookCell(cell);
  return read.kind === 'value' ? read.text : null;
}

function manualSelection(
  workbook: ExcelJS.Workbook,
  input: FormulaScriptPreviewSelectionInput,
): FormulaScriptPreviewSelection {
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || !Number.isSafeInteger(input.sheetId) || !Number.isSafeInteger(input.headerRow)
    || !Number.isSafeInteger(input.titleColumn) || !Number.isSafeInteger(input.bodyColumn)) {
    throw new Error('工作表、表头行和两列须为有效整数');
  }
  const sheet = workbook.worksheets.find(item => item.id === input.sheetId);
  if (!sheet) throw new Error('所选工作表不存在');
  if (input.headerRow < 1 || input.headerRow > Math.min(sheet.rowCount, 20)) {
    throw new Error('表头行须位于工作表前 20 行内');
  }
  if (input.titleColumn < 1 || input.titleColumn > sheet.columnCount
    || input.bodyColumn < 1 || input.bodyColumn > sheet.columnCount) {
    throw new Error('所选列超出工作表范围');
  }
  if (input.titleColumn === input.bodyColumn) throw new Error('标题列和文案列不能是同一列');
  const headerRow = sheet.getRow(input.headerRow);
  return {
    source: 'manual',
    sheetId: sheet.id,
    sheetName: sheet.name,
    headerRow: input.headerRow,
    titleColumn: input.titleColumn,
    bodyColumn: input.bodyColumn,
    titleHeader: normalizeFormulaScriptHeader(plainCellText(headerRow.getCell(input.titleColumn)) ?? ''),
    bodyHeader: normalizeFormulaScriptHeader(plainCellText(headerRow.getCell(input.bodyColumn)) ?? ''),
    titleMatch: 'manual',
    bodyMatch: 'manual',
  };
}

export async function previewFormulaScriptIntake(
  bytes: Buffer,
  input?: FormulaScriptPreviewSelectionInput,
): Promise<FormulaScriptIntakePreview> {
  validateFormulaWorkbookBudget(bytes);
  const workbook = new ExcelJS.Workbook();
  type LoadInput = Parameters<ExcelJS.Workbook['xlsx']['load']>[0];
  await workbook.xlsx.load(bytes as unknown as LoadInput);

  const sheets: FormulaScriptPreviewSheet[] = workbook.worksheets.map(sheet => {
    const scannedRows = Math.min(sheet.rowCount, 20);
    const samples: FormulaScriptPreviewSheet['samples'] = [];
    for (let rowNumber = 1; rowNumber <= scannedRows; rowNumber++) {
      const cells: Array<{ column: number; text: string }> = [];
      sheet.getRow(rowNumber).eachCell((cell, column) => {
        const read = readWorkbookCell(cell);
        const text = read.kind === 'value'
          ? read.text.slice(0, 160)
          : read.kind === 'formula' ? '[计算公式，已忽略]' : '[错误值，已忽略]';
        cells.push({ column, text });
      });
      samples.push({ row: rowNumber, cells });
    }
    return {
      id: sheet.id,
      name: sheet.name,
      rowCount: sheet.rowCount,
      columnCount: sheet.columnCount,
      headerRows: Array.from({ length: scannedRows }, (_, index) => index + 1),
      samples,
    };
  });

  const candidates: FormulaScriptPreviewSelection[] = [];
  for (const sheet of workbook.worksheets) {
    const lastRow = Math.min(sheet.rowCount, 20);
    for (let rowNumber = 1; rowNumber <= lastRow; rowNumber++) {
      const titles: Array<{ column: number; header: string; match: FormulaScriptPreviewMatch }> = [];
      const bodies: Array<{ column: number; header: string; match: FormulaScriptPreviewMatch }> = [];
      sheet.getRow(rowNumber).eachCell((cell, column) => {
        const raw = plainCellText(cell);
        if (raw === null) return;
        const header = normalizeFormulaScriptHeader(raw);
        const match: FormulaScriptPreviewMatch = raw === header ? 'exact' : 'normalized';
        if (TITLE_HEADERS.has(header)) titles.push({ column, header, match });
        if (BODY_HEADERS.has(header)) bodies.push({ column, header, match });
      });
      for (const title of titles) {
        for (const body of bodies) {
          candidates.push({
            source: 'auto',
            sheetId: sheet.id,
            sheetName: sheet.name,
            headerRow: rowNumber,
            titleColumn: title.column,
            bodyColumn: body.column,
            titleHeader: title.header,
            bodyHeader: body.header,
            titleMatch: title.match,
            bodyMatch: body.match,
          });
        }
      }
    }
  }
  const selection = input !== undefined
    ? manualSelection(workbook, input)
    : candidates.length === 1 ? candidates[0]! : null;

  const samples: FormulaScriptPreviewSample[] = [];
  const importableRows: FormulaScriptPreviewSample[] = [];
  const incompleteRows: FormulaScriptPreviewIncompleteRow[] = [];
  const issues: FormulaScriptPreviewIssue[] = [];
  const counts: FormulaScriptIntakePreview['counts'] = {
    importableRows: 0,
    incompleteRows: 0,
    emptyRowsSkipped: 0,
    missingTitle: 0,
    missingBody: 0,
    formulaCells: 0,
    errorCells: 0,
  };
  if (selection) {
    const sheet = workbook.worksheets.find(item => item.id === selection!.sheetId)!;
    for (let rowNumber = selection.headerRow + 1; rowNumber <= sheet.rowCount; rowNumber++) {
      const row = sheet.getRow(rowNumber);
      const titleCell = row.getCell(selection.titleColumn);
      const bodyCell = row.getCell(selection.bodyColumn);
      const titleRead = readWorkbookCell(titleCell);
      const bodyRead = readWorkbookCell(bodyCell);
      const title = titleRead.kind === 'value' ? titleRead.text.replace(/\r\n?/g, '\n') : '';
      const bodyText = bodyRead.kind === 'value' ? bodyRead.text.replace(/\r\n?/g, '\n') : '';
      const titleStatus = titleRead.kind !== 'value'
        ? titleRead.kind
        : title.trim() ? 'present' : 'missing';
      const bodyStatus = bodyRead.kind !== 'value'
        ? bodyRead.kind
        : bodyText.trim() ? 'present' : 'missing';
      if (titleStatus === 'missing' && bodyStatus === 'missing') {
        counts.emptyRowsSkipped += 1;
        continue;
      }
      const addIssue = (
        field: 'title' | 'bodyText',
        column: number,
        cell: ExcelJS.Cell,
        status: 'missing' | 'formula' | 'error',
      ) => {
        const label = field === 'title' ? '标题' : '文案';
        if (status === 'missing') {
          issues.push({
            sheetId: sheet.id, sheet: sheet.name, row: rowNumber, column, field,
            code: field === 'title' ? 'missing_title' : 'missing_body',
            message: `工作表「${sheet.name}」第 ${rowNumber} 行缺少${label}`,
          });
        } else {
          issues.push({
            sheetId: sheet.id, sheet: sheet.name, row: rowNumber, column, field,
            code: status,
            message: status === 'formula'
              ? `工作表「${sheet.name}」第 ${rowNumber} 行 ${cell.address} 单元格（${label}）是计算公式，请转为值后导入`
              : `工作表「${sheet.name}」第 ${rowNumber} 行 ${cell.address} 单元格（${label}）包含错误值，请修正后导入`,
          });
        }
      };
      for (const [field, status, column, cell] of [
        ['title', titleStatus, selection.titleColumn, titleCell] as const,
        ['bodyText', bodyStatus, selection.bodyColumn, bodyCell] as const,
      ]) {
        if (status === 'present') continue;
        addIssue(field, column, cell, status);
        if (status === 'missing') {
          if (field === 'title') counts.missingTitle += 1;
          else counts.missingBody += 1;
        } else if (status === 'formula') {
          counts.formulaCells += 1;
        } else {
          counts.errorCells += 1;
        }
      }
      if (titleStatus !== 'present' || bodyStatus !== 'present') {
        counts.incompleteRows += 1;
        incompleteRows.push({
          sheetId: sheet.id,
          sheet: sheet.name,
          row: rowNumber,
          title: titleRead.kind === 'value' ? title : '',
          bodyText: bodyRead.kind === 'value' ? bodyText : '',
          fixable: (titleStatus === 'present' || titleStatus === 'missing')
            && (bodyStatus === 'present' || bodyStatus === 'missing'),
        });
        continue;
      }
      counts.importableRows += 1;
      const sample = { row: rowNumber, title, bodyText };
      importableRows.push(sample);
      if (samples.length < 3) samples.push(sample);
    }
  }

  return {
    fingerprint: createHash('sha256').update(bytes).digest('hex'),
    status: selection ? 'ready' : 'selection_required',
    ...(selection ? {} : { reason: candidates.length > 1 ? 'ambiguous' : 'no_match' }),
    selection,
    candidates,
    sheets,
    samples,
    importableRows,
    incompleteRows,
    issues,
    matchCounts: selection ? {
      exact: Number(selection.titleMatch === 'exact') + Number(selection.bodyMatch === 'exact'),
      normalized: Number(selection.titleMatch === 'normalized') + Number(selection.bodyMatch === 'normalized'),
      manual: Number(selection.titleMatch === 'manual') + Number(selection.bodyMatch === 'manual'),
    } : { exact: 0, normalized: 0, manual: 0 },
    counts,
  };
}
