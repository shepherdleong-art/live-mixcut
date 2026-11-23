import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { BatchDomainError } from '../errors.ts';
import { isDouyinTemplateCode, type ViralPlatform } from './platforms.ts';
import {
  parseViralTemplateWorkbook,
  viralTemplateContentFingerprint,
  type ViralTemplateImportReport,
  type ViralTemplateStatus,
} from './template-import.ts';

/**
 * 爆文模板库（应用级）：从 xlsx 导入、按版本保存、列表/停用、按品类挑模板、文风分析缓存。
 *
 * 数据表见 lib/live-mixcut/schema-v10-sql.ts（模板库/条目/文风缓存）与 v11（脚本编号列）：
 * - 每个版本是 live_mixcut_viral_template_libraries 的一行，revision 递增；
 *   「当前版本 = 最大 revision」，旧版本与其条目完整保留，导入后自然切到新版本。
 * - 条目状态由导入判定（usable / unusable / needs_check）；disabled 是用户停用，两者互不覆盖。
 * - 运行时不读 creative studio 的任何数据、配置或代码；推荐打分规则在本文件里自成一套。
 */

export interface ViralTemplateLibraryRow {
  id: string;
  revision: number;
  sourceFilename: string;
  sourceFingerprint: string;
  reportJson: string;
  importedAt: string;
}

/** 模板库版本视图（一份导入 = 一个版本）。 */
export interface ViralTemplateLibraryView {
  id: string;
  revision: number;
  sourceFilename: string;
  sourceFingerprint: string;
  importedAt: string;
  report: ViralTemplateImportReport;
}

export interface ViralTemplateLibraryCounts {
  total: number;
  usable: number;
  unusable: number;
  needsCheck: number;
  disabled: number;
}

export interface ViralTemplateCategoryCount {
  category: string;
  count: number;
}

export interface ViralTemplateVersionSummary {
  id: string;
  revision: number;
  sourceFilename: string;
  importedAt: string;
  totalRows: number;
  usableRows: number;
  disabledRows: number;
  current: boolean;
}

export interface ViralTemplateEntryRow {
  id: string;
  libraryId: string;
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
  status: ViralTemplateStatus;
  statusReason: string;
  disabled: number;
  createdAt: string;
}

/** 对外条目视图：disabled 转成布尔值，并补上内容指纹（文风缓存用）。 */
export interface ViralTemplateEntryView extends Omit<ViralTemplateEntryRow, 'disabled'> {
  disabled: boolean;
  contentFingerprint: string;
  platform: ViralPlatform | null;
}

export interface ViralTemplateLibraryOverview {
  library: ViralTemplateLibraryView | null;
  counts: ViralTemplateLibraryCounts;
  categories: ViralTemplateCategoryCount[];
  versions: ViralTemplateVersionSummary[];
}

export interface ViralTemplateListOptions {
  libraryId?: string;
  category?: string;
  subCategory?: string;
  q?: string;
  status?: ViralTemplateStatus | 'all';
  disabled?: 'all' | 'enabled' | 'disabled';
  page?: number;
  pageSize?: number;
}

export interface ViralTemplateListResult {
  libraryId: string | null;
  entries: ViralTemplateEntryView[];
  total: number;
  page: number;
  pageSize: number;
}

export const VIRAL_TEMPLATE_LIST_DEFAULT_PAGE_SIZE = 50;
export const VIRAL_TEMPLATE_LIST_MAX_PAGE_SIZE = 200;

function parseReport(reportJson: string): ViralTemplateImportReport {
  try {
    return JSON.parse(reportJson) as ViralTemplateImportReport;
  } catch {
    return {
      sheetName: '', sheetCounts: {}, mergedCategorySheets: false,
      totalRows: 0, usableRows: 0, unusableRows: 0, needsCheckRows: 0,
      statusCounts: { usable: 0, unusable: 0, needs_check: 0 }, issues: [],
    };
  }
}

function toLibraryView(row: ViralTemplateLibraryRow): ViralTemplateLibraryView {
  return {
    id: row.id,
    revision: row.revision,
    sourceFilename: row.sourceFilename,
    sourceFingerprint: row.sourceFingerprint,
    importedAt: row.importedAt,
    report: parseReport(row.reportJson),
  };
}

function toEntryView(row: ViralTemplateEntryRow): ViralTemplateEntryView {
  return {
    ...row,
    disabled: row.disabled === 1,
    contentFingerprint: viralTemplateContentFingerprint(row),
    platform: templatePlatform(row.scriptCode),
  };
}

/** DJ 加数字表示抖音专用模板，旧编号和空编号仍可用于各平台。 */
function templatePlatform(scriptCode: string): ViralPlatform | null {
  return isDouyinTemplateCode(scriptCode) ? '抖音' : null;
}

/** 当前版本：revision 最大的那一份库。 */
export function getCurrentViralTemplateLibraryRow(db: Database.Database): ViralTemplateLibraryRow | null {
  return (db.prepare(`
    SELECT * FROM live_mixcut_viral_template_libraries ORDER BY revision DESC LIMIT 1
  `).get() as ViralTemplateLibraryRow | undefined) ?? null;
}

function findLibraryRow(db: Database.Database, libraryId: string): ViralTemplateLibraryRow | null {
  return (db.prepare(`
    SELECT * FROM live_mixcut_viral_template_libraries WHERE id = ?
  `).get(libraryId) as ViralTemplateLibraryRow | undefined) ?? null;
}

function readLibraryCounts(db: Database.Database, libraryId: string): ViralTemplateLibraryCounts {
  const counts: ViralTemplateLibraryCounts = { total: 0, usable: 0, unusable: 0, needsCheck: 0, disabled: 0 };
  const rows = db.prepare(`
    SELECT status, disabled, COUNT(*) AS count
    FROM live_mixcut_viral_template_entries WHERE libraryId = ?
    GROUP BY status, disabled
  `).all(libraryId) as Array<{ status: ViralTemplateStatus; disabled: number; count: number }>;
  for (const row of rows) {
    const count = Number(row.count);
    counts.total += count;
    if (row.status === 'usable') counts.usable += count;
    else if (row.status === 'unusable') counts.unusable += count;
    else counts.needsCheck += count;
    if (row.disabled === 1) counts.disabled += count;
  }
  return counts;
}

function listVersionSummaries(db: Database.Database, currentId: string | null): ViralTemplateVersionSummary[] {
  const rows = db.prepare(`
    SELECT l.*,
      (SELECT COUNT(*) FROM live_mixcut_viral_template_entries e WHERE e.libraryId = l.id) AS totalRows,
      (SELECT COUNT(*) FROM live_mixcut_viral_template_entries e WHERE e.libraryId = l.id AND e.status = 'usable') AS usableRows,
      (SELECT COUNT(*) FROM live_mixcut_viral_template_entries e WHERE e.libraryId = l.id AND e.disabled = 1) AS disabledRows
    FROM live_mixcut_viral_template_libraries l
    ORDER BY l.revision DESC
  `).all() as Array<ViralTemplateLibraryRow & { totalRows: number; usableRows: number; disabledRows: number }>;
  return rows.map((row) => ({
    id: row.id,
    revision: row.revision,
    sourceFilename: row.sourceFilename,
    importedAt: row.importedAt,
    totalRows: Number(row.totalRows),
    usableRows: Number(row.usableRows),
    disabledRows: Number(row.disabledRows),
    current: row.id === currentId,
  }));
}

function listCategoryCounts(db: Database.Database, libraryId: string): ViralTemplateCategoryCount[] {
  return (db.prepare(`
    SELECT category, COUNT(*) AS count FROM live_mixcut_viral_template_entries
    WHERE libraryId = ? GROUP BY category ORDER BY category
  `).all(libraryId) as Array<{ category: string; count: number }>)
    .map((row) => ({ category: row.category, count: Number(row.count) }));
}

/** 设置页总览：当前版本、各状态计数、类目清单与历史版本。 */
export function getViralTemplateLibraryOverview(db: Database.Database): ViralTemplateLibraryOverview {
  const currentRow = getCurrentViralTemplateLibraryRow(db);
  if (!currentRow) {
    return {
      library: null,
      counts: { total: 0, usable: 0, unusable: 0, needsCheck: 0, disabled: 0 },
      categories: [],
      versions: [],
    };
  }
  return {
    library: toLibraryView(currentRow),
    counts: readLibraryCounts(db, currentRow.id),
    categories: listCategoryCounts(db, currentRow.id),
    versions: listVersionSummaries(db, currentRow.id),
  };
}

export interface ImportViralTemplateLibraryInput {
  bytes: Buffer;
  filename?: string;
  now?: () => Date;
}

export interface ImportViralTemplateLibraryResult {
  library: ViralTemplateLibraryView;
  counts: ViralTemplateLibraryCounts;
  created: boolean;
}

/**
 * 导入一份模板表：解析 → 单事务写入新版本 → 新版本自动成为当前版本。
 * 每次成功导入都生成 revision+1（同文件重复导入也留一版，便于对照导入报告）。
 */
export async function importViralTemplateLibrary(
  db: Database.Database,
  input: ImportViralTemplateLibraryInput,
): Promise<ImportViralTemplateLibraryResult> {
  const filename = (input.filename ?? '爆文模板.xlsx').trim().slice(0, 260) || '爆文模板.xlsx';
  const parsed = await parseViralTemplateWorkbook(input.bytes);
  if (parsed.entries.length === 0) {
    throw new BatchDomainError('invalid_input',
      parsed.report.issues.map((issue) => issue.message).join('；') || '这份表里没有可用的模板条目');
  }
  const sourceFingerprint = createHash('sha256').update(input.bytes).digest('hex');
  const nowIso = (input.now ?? (() => new Date()))().toISOString();
  const libraryId = randomUUID();

  const write = db.transaction(() => {
    const nextRevision = (db.prepare(`
      SELECT COALESCE(MAX(revision), 0) + 1 AS next FROM live_mixcut_viral_template_libraries
    `).get() as { next: number }).next;
    db.prepare(`
      INSERT INTO live_mixcut_viral_template_libraries
        (id, revision, sourceFilename, sourceFingerprint, reportJson, importedAt)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(libraryId, nextRevision, filename, sourceFingerprint, JSON.stringify(parsed.report), nowIso);
    const insertEntry = db.prepare(`
      INSERT INTO live_mixcut_viral_template_entries
        (id, libraryId, sourceRow, sourceTemplateId, scriptCode, category, subCategory, name, title,
         refText, structureText, structureSummary, status, statusReason, disabled, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
    `);
    for (const entry of parsed.entries) {
      insertEntry.run(
        randomUUID(), libraryId, entry.sourceRow, entry.sourceTemplateId, entry.scriptCode,
        entry.category, entry.subCategory, entry.name, entry.title, entry.refText,
        entry.structureText, entry.structureSummary, entry.status, entry.statusReason, nowIso,
      );
    }
    return nextRevision;
  });
  write.immediate();
  const row = findLibraryRow(db, libraryId);
  if (!row) throw new Error('模板库写入后读不回来');
  return {
    library: toLibraryView(row),
    counts: readLibraryCounts(db, libraryId),
    created: true,
  };
}

/** 列出条目：按类目/子类目筛选；搜索编号、名称、标题与参考文案；分页。 */
export function listViralTemplateEntries(
  db: Database.Database,
  options: ViralTemplateListOptions = {},
): ViralTemplateListResult {
  const currentRow = getCurrentViralTemplateLibraryRow(db);
  const libraryId = options.libraryId?.trim() || currentRow?.id || null;
  const page = Math.max(1, Math.floor(Number(options.page) || 1));
  const pageSize = Math.max(1, Math.min(
    VIRAL_TEMPLATE_LIST_MAX_PAGE_SIZE,
    Math.floor(Number(options.pageSize) || VIRAL_TEMPLATE_LIST_DEFAULT_PAGE_SIZE),
  ));
  if (!libraryId) return { libraryId: null, entries: [], total: 0, page, pageSize };

  const conditions = ['libraryId = ?'];
  const params: unknown[] = [libraryId];
  if (options.category?.trim()) {
    conditions.push('category = ?');
    params.push(options.category.trim());
  }
  if (options.subCategory?.trim()) {
    conditions.push('subCategory = ?');
    params.push(options.subCategory.trim());
  }
  if (options.status && options.status !== 'all') {
    if (!['usable', 'unusable', 'needs_check'].includes(options.status)) {
      throw new BatchDomainError('invalid_input', '无效的模板状态筛选');
    }
    conditions.push('status = ?');
    params.push(options.status);
  }
  if (options.disabled === 'enabled') conditions.push('disabled = 0');
  else if (options.disabled === 'disabled') conditions.push('disabled = 1');
  const q = options.q?.trim();
  if (q) {
    conditions.push(`(name LIKE ? OR title LIKE ? OR refText LIKE ? OR category LIKE ?
      OR subCategory LIKE ? OR scriptCode LIKE ? OR sourceTemplateId LIKE ?)`);
    const like = `%${q}%`;
    params.push(like, like, like, like, like, like, like);
  }
  const where = conditions.join(' AND ');
  const total = Number((db.prepare(`
    SELECT COUNT(*) AS count FROM live_mixcut_viral_template_entries WHERE ${where}
  `).get(...params) as { count: number }).count);
  const rows = db.prepare(`
    SELECT * FROM live_mixcut_viral_template_entries WHERE ${where}
    ORDER BY category, subCategory, sourceRow
    LIMIT ? OFFSET ?
  `).all(...params, pageSize, (page - 1) * pageSize) as ViralTemplateEntryRow[];
  return { libraryId, entries: rows.map(toEntryView), total, page, pageSize };
}

export function getViralTemplateEntry(db: Database.Database, entryId: string): ViralTemplateEntryView | null {
  const row = db.prepare(`
    SELECT * FROM live_mixcut_viral_template_entries WHERE id = ?
  `).get(entryId) as ViralTemplateEntryRow | undefined;
  return row ? toEntryView(row) : null;
}

/** 停用/启用单条模板；停用只影响自动挑模板，不改变导入判定与历史版本。 */
export function setViralTemplateEntryDisabled(
  db: Database.Database,
  entryId: string,
  disabled: boolean,
): ViralTemplateEntryView {
  if (!entryId || typeof entryId !== 'string') throw new BatchDomainError('invalid_input', '缺少模板条目');
  const result = db.prepare(`
    UPDATE live_mixcut_viral_template_entries SET disabled = ? WHERE id = ?
  `).run(disabled ? 1 : 0, entryId);
  if (result.changes === 0) throw new BatchDomainError('not_found', '模板条目不存在');
  const entry = getViralTemplateEntry(db, entryId);
  if (!entry) throw new BatchDomainError('not_found', '模板条目不存在');
  return entry;
}

// ---------------------------------------------------------------------------
// 按品类自动挑模板：沿用 creative studio 的本地推荐（同类目 + 子类目 + 卖点关键词打分），
// 在这里再加「同子类目优先，不够扩到同类目」的分层选择；停用和不可用的模板不参与。
// ---------------------------------------------------------------------------

export interface ViralTemplateRecommendInput {
  libraryId?: string;
  platform?: ViralPlatform;
  /** 产品类目（如「沙发」）。 */
  category?: string;
  /** 产品子类目（如「真皮沙发」）。 */
  subCategory?: string;
  /** 卖点关键词；与 sellingPointTexts 一起参与关键词打分。 */
  keywords?: string[];
  /** 卖点原文（标题 + 详解），用于「子类目相关」加分与关键词命中。 */
  sellingPointTexts?: string[];
  /** 同类目不够时是否放宽到其它类目（默认 false，只在本类目内扩）。 */
  expandBeyondCategory?: boolean;
  limit?: number;
}

export interface ViralTemplateRecommendation {
  entry: ViralTemplateEntryView;
  score: number;
  tier: 'sub_category' | 'category' | 'other_category';
  reasons: string[];
}

export interface ViralTemplateRecommendResult {
  recommendations: ViralTemplateRecommendation[];
  /** 当前库里符合平台、可用且未停用的模板数。 */
  usableCount: number;
  matchedCategory: string | null;
  message: string | null;
}

const CN_RUN = /[\u4e00-\u9fff]{2,}/g;
const NUM_UNIT = /\d+(?:\.\d+)?\s?(?:cm|mm|m|米|厘米|度|升|斤|瓦|w|W|%)/g;

function normalizeMatchText(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function textIncludesEither(left: string, right: string): boolean {
  const a = normalizeMatchText(left);
  const b = normalizeMatchText(right);
  if (!a || !b) return false;
  return a.includes(b) || b.includes(a);
}

/** 可解释分词：连续中文串收整体（≤6 字）+ 2–4 字滑窗，另收数字单位 token。 */
export function tokenizeViralTemplateMatch(text: string): Set<string> {
  const tokens = new Set<string>();
  const normalized = normalizeMatchText(text);
  for (const match of normalized.matchAll(CN_RUN)) {
    const run = match[0];
    if (run.length <= 6) tokens.add(run);
    if (run.length > 2) {
      for (let size = 2; size <= Math.min(4, run.length - 1); size += 1) {
        for (let index = 0; index + size <= run.length; index += 1) tokens.add(run.slice(index, index + size));
      }
    }
  }
  for (const match of normalized.matchAll(NUM_UNIT)) tokens.add(match[0].replace(/\s+/g, ''));
  return tokens;
}

function templateMatchText(entry: ViralTemplateEntryView): string {
  // 与 creative studio 同口径：名称/标题全文 + 参考文案前 200 字 + 结构摘要。
  return [entry.name, entry.title, entry.refText.slice(0, 200), entry.structureSummary].join('\n');
}

function compareRanked(left: ViralTemplateRecommendation, right: ViralTemplateRecommendation): number {
  if (right.score !== left.score) return right.score - left.score;
  // 同分按源表行号，再按条目 ID，保证相同输入排序稳定。
  if (left.entry.sourceRow !== right.entry.sourceRow) return left.entry.sourceRow - right.entry.sourceRow;
  return left.entry.id < right.entry.id ? -1 : left.entry.id > right.entry.id ? 1 : 0;
}

/** 给一条模板按「类目 + 子类目 + 卖点关键词」打分，并写清命中原因。 */
function scoreEntry(
  entry: ViralTemplateEntryView,
  input: {
    category: string;
    subCategory: string;
    sellingPointTexts: string[];
    keywordTokens: Set<string>;
  },
): ViralTemplateRecommendation {
  let score = 0;
  const reasons: string[] = [];
  const categoryMatched = Boolean(input.category && entry.category && textIncludesEither(input.category, entry.category));
  if (categoryMatched) {
    score += 10;
    reasons.push(`同类目：${entry.category}`);
  }
  const subCategoryMatched = Boolean(
    input.subCategory && entry.subCategory && textIncludesEither(input.subCategory, entry.subCategory),
  );
  if (subCategoryMatched) {
    score += 6;
    reasons.push(`同子类目：${entry.subCategory}`);
  }
  if (entry.subCategory && input.sellingPointTexts.some((text) => normalizeMatchText(text).includes(normalizeMatchText(entry.subCategory)))) {
    score += 4;
    reasons.push(`子类目相关：${entry.subCategory}`);
  }
  if (input.keywordTokens.size > 0) {
    const templateTokens = tokenizeViralTemplateMatch(templateMatchText(entry));
    const hits = [...input.keywordTokens].filter((token) => templateTokens.has(token)).sort();
    if (hits.length > 0) {
      score += Math.min(10, hits.length * 2);
      reasons.push(`命中卖点关键词：${hits.slice(0, 6).join('、')}`);
    }
  }
  return {
    entry,
    score,
    tier: subCategoryMatched ? 'sub_category' : categoryMatched ? 'category' : 'other_category',
    reasons,
  };
}

function readUsableTemplateRows(db: Database.Database, libraryId: string): ViralTemplateEntryRow[] {
  return db.prepare(`
    SELECT * FROM live_mixcut_viral_template_entries
    WHERE libraryId = ? AND status = 'usable' AND disabled = 0
    ORDER BY category, subCategory, sourceRow
  `).all(libraryId) as ViralTemplateEntryRow[];
}

function appliesToPlatform(row: ViralTemplateEntryRow, platform?: ViralPlatform): boolean {
  const marked = templatePlatform(row.scriptCode);
  return !platform || !marked || marked === platform;
}

/** 模板库里某个类目下（不传类目就全部）可用模板的子类目；去重、稳定排序。 */
export function readViralTemplateSubCategories(
  db: Database.Database,
  input: { category?: string; libraryId?: string; platform?: ViralPlatform } = {},
): string[] {
  const libraryId = input.libraryId?.trim() || getCurrentViralTemplateLibraryRow(db)?.id || null;
  if (!libraryId) return [];
  const category = (input.category ?? '').trim();
  const rows = readUsableTemplateRows(db, libraryId).filter(row =>
    row.subCategory && (!category || textIncludesEither(category, row.category)) && appliesToPlatform(row, input.platform));
  return [...new Set(rows.map(row => row.subCategory))].sort();
}

/** 同类目先挑平台专用模板，每组内再按子类目和卖点排序。 */
export function recommendViralTemplates(
  db: Database.Database,
  input: ViralTemplateRecommendInput,
): ViralTemplateRecommendResult {
  const limit = Math.max(1, Math.min(50, Math.floor(Number(input.limit) || 12)));
  const category = (input.category ?? '').trim();
  const subCategory = (input.subCategory ?? '').trim();
  const libraryId = input.libraryId?.trim()
    || getCurrentViralTemplateLibraryRow(db)?.id
    || null;
  if (!libraryId) {
    return { recommendations: [], usableCount: 0, matchedCategory: null, message: '模板库还没有导入模板' };
  }
  const usable = readUsableTemplateRows(db, libraryId)
    .filter(row => appliesToPlatform(row, input.platform)).map(toEntryView);
  const usableCount = usable.length;
  if (usable.length === 0) {
    return { recommendations: [], usableCount, matchedCategory: null, message: '模板库没有可用且未停用的模板' };
  }

  const sellingPointTexts = [...(input.sellingPointTexts ?? []), ...(input.keywords ?? [])]
    .map((text) => String(text ?? '').trim())
    .filter(Boolean);
  const keywordTokens = new Set<string>();
  for (const text of sellingPointTexts) {
    for (const token of tokenizeViralTemplateMatch(text)) keywordTokens.add(token);
  }

  const scored = usable
    .filter((entry) => !category || textIncludesEither(category, entry.category))
    .map((entry) => scoreEntry(entry, { category, subCategory, sellingPointTexts, keywordTokens }));

  let pool = scored;
  let matchedCategory: string | null = category || null;
  if (category && scored.length === 0) {
    if (!input.expandBeyondCategory) {
      return {
        recommendations: [],
        usableCount,
        matchedCategory: null,
        message: `模板库里没有「${category}」类目的可用模板，请先在设置里导入或启用相关模板`,
      };
    }
    matchedCategory = null;
    pool = usable.map((entry) => scoreEntry(entry, { category: '', subCategory, sellingPointTexts, keywordTokens }));
  }
  if (!category) matchedCategory = null;

  const ordered = pool.sort((left, right) => {
    const platformOrder = input.platform
      ? Number(right.entry.platform === input.platform) - Number(left.entry.platform === input.platform) : 0;
    const subCategoryOrder = Number(right.tier === 'sub_category') - Number(left.tier === 'sub_category');
    return platformOrder || subCategoryOrder || compareRanked(left, right);
  });
  return {
    recommendations: ordered.slice(0, limit),
    usableCount,
    matchedCategory,
    message: null,
  };
}

export function supplementTemplateCategory(frozen: {
  templateCategory?: string;
  templateSnapshots?: Record<string, { category?: string }>;
}): string | undefined {
  return frozen.templateCategory ?? Object.values(frozen.templateSnapshots ?? {})[0]?.category;
}

/** 补写优先用同类目的平台专用模板，剩余名额用同类目普通模板。 */
export function readUnusedViralTemplateEntries(db: Database.Database, usedIds: ReadonlySet<string>,
  platform: ViralPlatform, category?: string): ViralTemplateEntryView[] {
  const library = getCurrentViralTemplateLibraryRow(db);
  if (!library) return [];
  const rows = readUsableTemplateRows(db, library.id).filter(row =>
    !usedIds.has(row.id) && appliesToPlatform(row, platform)
    && (!category || textIncludesEither(category, row.category)));
  return rows.map(toEntryView).sort((left, right) =>
    Number(right.platform === platform) - Number(left.platform === platform));
}

// ---------------------------------------------------------------------------
// 文风分析缓存：键 = 模板内容指纹 + 模型身份（JSON 稳定序列化）；只写成功结果。
// 07 写文案时先查这里，命中就不再调用模型。
// ---------------------------------------------------------------------------

/** 模型身份稳定序列化：对象键排序，保证同一模型身份每次得到同一个缓存键。 */
export function stableViralTemplateModelIdentity(modelIdentity: unknown): string {
  const stable = (value: unknown): string => {
    if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
    if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stable(record[key])}`).join(',')}}`;
  };
  return stable(modelIdentity);
}

export interface ViralTemplateStyleCacheHit<Analysis = unknown> {
  analysis: Analysis;
  analysisJson: string;
  createdAt: string;
}

export function readViralTemplateStyleCache<Analysis = unknown>(
  db: Database.Database,
  templateFingerprint: string,
  modelIdentity: unknown,
): ViralTemplateStyleCacheHit<Analysis> | null {
  if (!templateFingerprint?.trim()) throw new BatchDomainError('invalid_input', '缺少模板内容指纹');
  const modelIdentityJson = stableViralTemplateModelIdentity(modelIdentity);
  const row = db.prepare(`
    SELECT analysisJson, createdAt FROM live_mixcut_viral_template_style_cache
    WHERE templateFingerprint = ? AND modelIdentityJson = ?
  `).get(templateFingerprint, modelIdentityJson) as { analysisJson: string; createdAt: string } | undefined;
  if (!row) return null;
  try {
    return {
      analysis: JSON.parse(row.analysisJson) as Analysis,
      analysisJson: row.analysisJson,
      createdAt: row.createdAt,
    };
  } catch {
    // 理论上 json_valid 保证可解析；真坏了就当没命中，让调用方重新分析。
    return null;
  }
}

export interface WriteViralTemplateStyleCacheInput {
  templateFingerprint: string;
  modelIdentity: unknown;
  analysis: unknown;
  now?: () => Date;
}

export function writeViralTemplateStyleCache(
  db: Database.Database,
  input: WriteViralTemplateStyleCacheInput,
): void {
  if (!input.templateFingerprint?.trim()) throw new BatchDomainError('invalid_input', '缺少模板内容指纹');
  const analysisJson = JSON.stringify(input.analysis);
  if (analysisJson === undefined) throw new BatchDomainError('invalid_input', '文风分析结果不能为空');
  const createdAt = (input.now ?? (() => new Date()))().toISOString();
  db.prepare(`
    INSERT INTO live_mixcut_viral_template_style_cache
      (id, templateFingerprint, modelIdentityJson, analysisJson, createdAt)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(templateFingerprint, modelIdentityJson) DO NOTHING
  `).run(
    randomUUID(), input.templateFingerprint,
    stableViralTemplateModelIdentity(input.modelIdentity), analysisJson, createdAt,
  );
}
