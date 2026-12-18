/**
 * 卖点归纳摘要（方案 C 工单 02）。
 *
 * 现有卖点库的每条 `live_mixcut_viral_selling_points` 是可独立勾选的事实（带原文、限定、
 * 版本内 id 和证据位置）。本模块在不建第二套卖点体系的前提下，为同一版本增加跨组归纳：
 * 一句产品概括、按购买理由归并的核心卖点主题、可见画面要求和仅资料分类。
 *
 * 摘要只存在该版本 `reportJson.summary` 的版本化 JSON 里，不新增表、不改精简 v1 结构，
 * 因此 ADR-0012 的备份/收敛约定不变。旧版本没有该字段时按「无摘要」只读浏览。
 * 模型输出先在这里做确定性校验：组编号必须全覆盖且不重复、主题/要求只能引用本主题事实、
 * 数字/材质/认证/功效/绝对化说法/型号必须能在所属已核验事实里找到；同主题同单位数字冲突
 * 时不能只挑一个。全部校验通过后才发布新版本；失败保留旧版本。
 */
import { randomUUID } from 'node:crypto';
import {
  ABSOLUTE_WORDS, CERT_WORDS, EFFICACY_WORDS, MATERIAL_WORDS,
  type ViralSellingPointLimit,
} from './selling-point-rules.ts';

export const VIRAL_SELLING_POINT_SUMMARY_VERSION = 'viral-selling-point-summary/1' as const;

export type ViralSellingPointThemeKind = 'core' | 'info_only';

export interface ViralVisibleRequirement {
  id: string;
  text: string;
  /** 支撑这条可见要求的已保存事实 id（同一版本内）；非空且为所属主题 factIds 的子集。 */
  factIds: string[];
}

export interface ViralSellingPointTheme {
  id: string;
  ordinal: number;
  title: string;
  detail: string;
  kind: ViralSellingPointThemeKind;
  /** 引用的已保存事实 id；每条事实只归属一个主题。 */
  factIds: string[];
  visibleRequirements: ViralVisibleRequirement[];
}

export interface ViralSellingPointSummaryModelIdentity {
  id: string;
  name: string;
  model: string;
  executionScope?: 'external' | 'company';
}

export interface ViralSellingPointSummary {
  version: typeof VIRAL_SELLING_POINT_SUMMARY_VERSION;
  productSummary: string;
  themes: ViralSellingPointTheme[];
  generatedAt: string;
  /** 生成这份摘要的模型；之后改选模型不影响已发布版本的摘要。 */
  model: ViralSellingPointSummaryModelIdentity | null;
}

/** 交给归纳模型的最小输入：只有简短标题、事实编号和限定，不带图片、不带详解。 */
export interface ViralSellingPointSummaryInputGroup {
  id: string;
  title: string;
  factIds: string[];
  limits: ViralSellingPointLimit[];
}

export interface ViralSellingPointSummaryRequirementDraft {
  text: string;
  /** 引用所属主题内的组；省略表示整个主题。 */
  groupIds?: string[];
}

export interface ViralSellingPointSummaryThemeDraft {
  title: string;
  detail: string;
  kind: ViralSellingPointThemeKind;
  groupIds: string[];
  visibleRequirements?: ViralSellingPointSummaryRequirementDraft[];
}

export interface ViralSellingPointSummaryDraft {
  productSummary: string;
  themes: ViralSellingPointSummaryThemeDraft[];
}

/** 校验与映射需要的事实原文；不持久化，只来自已核验事实。 */
export interface ViralSellingPointSummaryMember {
  title: string;
  fact: string;
  evidenceQuote: string;
  limits: ViralSellingPointLimit[];
}

export interface ViralSellingPointSummaryGroupSource {
  /** 给模型的输入（G 编号 + 来源事实编号 + 限定）。 */
  input: ViralSellingPointSummaryInputGroup;
  /** 组内已核验事实原文，用于逐项核对摘要是否新增数字、材质、认证、功效、型号。 */
  members: ViralSellingPointSummaryMember[];
}

export interface ResolvedSellingPointSummaryTheme {
  title: string;
  detail: string;
  kind: ViralSellingPointThemeKind;
  groupIndexes: number[];
  visibleRequirements: Array<{ text: string; groupIndexes: number[] }>;
}

export interface ResolvedSellingPointSummaryDraft {
  productSummary: string;
  themes: ResolvedSellingPointSummaryTheme[];
}

export type SellingPointSummaryDraftValidation =
  | { ok: true; value: ResolvedSellingPointSummaryDraft }
  | { ok: false; issue: string };

const MAX_PRODUCT_SUMMARY_LENGTH = 300;
const MAX_THEME_TITLE_LENGTH = 120;
const MAX_THEME_DETAIL_LENGTH = 1200;
const MAX_REQUIREMENT_LENGTH = 240;

const CLAIM_WORD_SOURCE = [MATERIAL_WORDS, CERT_WORDS, EFFICACY_WORDS, ABSOLUTE_WORDS]
  .map(pattern => pattern.source).join('|');
// 型号/配置类编号：字母开头、含数字（XC2A、XC1B-A、A100、PS060、XQ15A）；12cm、3D 等不算。
const MODEL_TOKEN_SOURCE = '[A-Za-z]{1,12}[-_]?\\d{1,8}[A-Za-z0-9]*(?:-[A-Za-z0-9]+)*';
const NUMERIC_UNIT_SOURCE = '(\\d+(?:\\.\\d+)?)\\s*(厘米|毫米|千克|公斤|小时|分钟|米|cm|mm|kg|m|g|斤|根|层|年|档|%|％|秒)';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function firstArray(record: Record<string, unknown>, keys: readonly string[]): unknown[] | null {
  for (const key of keys) {
    const value = record[key];
    if (Array.isArray(value)) return value;
  }
  return null;
}

function firstText(record: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function refText(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null;
  if (typeof value === 'number' && Number.isFinite(value)) return `G${value}`;
  const record = asRecord(value);
  if (!record) return null;
  return firstText(record, ['id', 'groupId', 'group_id', 'factId', 'fact_id', 'ref', 'code']) || null;
}

function refStrings(record: Record<string, unknown>, keys: readonly string[]): string[] {
  const values = firstArray(record, keys) ?? [];
  return values.map(refText).filter((value): value is string => value !== null);
}

function normalizeKind(value: unknown): ViralSellingPointThemeKind | null {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase().replace(/[-\s]+/g, '_');
  if (key === 'core' || key === '核心' || key === '核心卖点') return 'core';
  if (key === 'info_only' || key === 'infoonly' || key === 'info' || key === '仅资料' || key === '资料') return 'info_only';
  return null;
}

/** 模型偶尔换字段名（theme/point/sellingPoints、requirement/requirements 等）；统一成稳定草稿形状，非法字段留给校验拒绝。 */
export function normalizeSellingPointSummaryDraft(raw: unknown): ViralSellingPointSummaryDraft {
  const record = asRecord(raw) ?? {};
  const productSummary = firstText(record, ['productSummary', 'product_summary', 'overview', 'summary', 'description']);
  const rawThemes = firstArray(record, ['themes', 'sellingPoints', 'points', 'groups', 'items']) ?? [];
  const themes: ViralSellingPointSummaryThemeDraft[] = [];
  for (const item of rawThemes) {
    const theme = asRecord(item);
    if (!theme) continue;
    const title = firstText(theme, ['title', 'name', 'summary', 'heading']);
    const detail = firstText(theme, ['detail', 'description', 'text', 'explanation']);
    const kindText = firstText(theme, ['kind', 'type', 'category', 'classification']);
    const kind = normalizeKind(kindText) ?? kindText;
    const groupIds = refStrings(theme, ['groupIds', 'group_ids', 'factIds', 'fact_ids', 'groups', 'facts', 'ids']);
    const rawRequirements = firstArray(theme,
      ['visibleRequirements', 'visible_requirements', 'requirements', 'visualRequirements', 'visible']) ?? [];
    const visibleRequirements: ViralSellingPointSummaryRequirementDraft[] = [];
    for (const entry of rawRequirements) {
      if (typeof entry === 'string') {
        if (entry.trim()) visibleRequirements.push({ text: entry.trim() });
        continue;
      }
      const requirement = asRecord(entry);
      if (!requirement) continue;
      const text = firstText(requirement, ['text', 'requirement', 'description', 'visible', 'content']);
      if (!text) continue;
      const requirementGroups = refStrings(requirement, ['groupIds', 'group_ids', 'factIds', 'fact_ids', 'groups', 'facts']);
      visibleRequirements.push({ text, ...(requirementGroups.length ? { groupIds: requirementGroups } : {}) });
    }
    themes.push({
      title, detail, kind: kind as ViralSellingPointThemeKind, groupIds,
      ...(visibleRequirements.length ? { visibleRequirements } : {}),
    });
  }
  return { productSummary, themes };
}

function memberBasisText(member: ViralSellingPointSummaryMember): string {
  return [member.title, member.fact, member.evidenceQuote, ...member.limits.map(limit => limit.text)]
    .filter(Boolean).join('\n');
}

function basisOf(members: readonly ViralSellingPointSummaryMember[]): string {
  return members.map(memberBasisText).join('\n');
}

/** 数字、材质/认证/功效/绝对化说法、型号编号必须能在所属已核验事实里逐项找到。 */
function validateClaimText(text: string, basis: string, label: string): string | null {
  const lowerBasis = basis.toLowerCase();
  const modelPattern = new RegExp(MODEL_TOKEN_SOURCE, 'g');
  for (const match of text.matchAll(modelPattern)) {
    if (!lowerBasis.includes(match[0].toLowerCase())) return `${label}里的型号「${match[0]}」在所属事实原文里找不到`;
  }
  const basisNumbers = new Set((basis.match(/\d+(?:\.\d+)?/g) ?? []).map(value => String(Number(value))));
  for (const match of text.matchAll(/\d+(?:\.\d+)?/g)) {
    if (!basisNumbers.has(String(Number(match[0])))) return `${label}里的数字「${match[0]}」在所属事实原文里找不到`;
  }
  const wordPattern = new RegExp(CLAIM_WORD_SOURCE, 'g');
  for (const match of text.matchAll(wordPattern)) {
    if (!basis.includes(match[0])) return `${label}里的说法「${match[0]}」在所属事实原文里找不到`;
  }
  return null;
}

function canonicalUnit(unit: string): string {
  const lower = unit.toLowerCase();
  if (unit === '厘米') return 'cm';
  if (unit === '毫米') return 'mm';
  if (unit === '千克' || unit === '公斤') return 'kg';
  if (unit === '小时') return 'h';
  if (unit === '分钟') return 'min';
  if (unit === '米') return 'm';
  if (unit === '％') return '%';
  return lower;
}

function numericUnitClaims(text: string): Array<{ value: string; unit: string }> {
  const pattern = new RegExp(NUMERIC_UNIT_SOURCE, 'gi');
  const claims: Array<{ value: string; unit: string }> = [];
  for (const match of text.matchAll(pattern)) {
    const number = Number(match[1]);
    claims.push({ value: Number.isFinite(number) ? String(number) : String(match[1]), unit: canonicalUnit(String(match[2])) });
  }
  return claims;
}

/**
 * 同一主题内同一单位出现多个不同数字（不同款、配置或资料冲突）时，摘要不得只写其中一个：
 * 要么并列写清各自数字（模型校验还会核对文字在事实原文里），要么完全不写这些数字。
 */
function checkNumericConflicts(themeText: string, members: readonly ViralSellingPointSummaryMember[], title: string): string | null {
  const byUnit = new Map<string, Set<string>>();
  for (const member of members) {
    for (const claim of numericUnitClaims(memberBasisText(member))) {
      const values = byUnit.get(claim.unit) ?? new Set<string>();
      values.add(claim.value);
      byUnit.set(claim.unit, values);
    }
  }
  const draftClaims = numericUnitClaims(themeText);
  for (const [unit, values] of byUnit) {
    if (values.size <= 1) continue;
    const mentioned = new Set(draftClaims.filter(claim => claim.unit === unit).map(claim => claim.value));
    if (!mentioned.size) continue;
    if (![...values].every(value => mentioned.has(value))) {
      return `主题「${title}」里同一单位（${unit}）有多个数字（${[...values].join('、')}），不能只写其中一个；请并列写清各自适用条件，或不写具体数字`;
    }
  }
  return null;
}

function normalizeKey(value: string): string {
  return value.trim().toUpperCase();
}

/**
 * 逐项校验一份归纳草稿，返回映射到组下标的稳定结果。
 * 校验失败会给出可回填给模型的 issue；不会自动丢弃/改写模型输出，也不发布半成品。
 */
export function validateSellingPointSummaryDraft(rawDraft: unknown,
  groups: readonly ViralSellingPointSummaryGroupSource[], productContext: string): SellingPointSummaryDraftValidation {
  if (!groups.length) return { ok: false, issue: '没有可归纳的已核验事实' };
  for (const [index, group] of groups.entries()) {
    if (!group.members.length) return { ok: false, issue: `事实组「${group.input.id || `G${index + 1}`}」缺少已核验事实原文` };
  }
  const draft = normalizeSellingPointSummaryDraft(rawDraft);
  if (!draft.productSummary) return { ok: false, issue: '产品概括不能为空' };
  if (draft.productSummary.length > MAX_PRODUCT_SUMMARY_LENGTH) return { ok: false, issue: '产品概括过长，请只写一句简短概括' };
  if (!draft.themes.length) return { ok: false, issue: '卖点归纳缺少非空主题数组' };

  const refMap = new Map<string, number>();
  groups.forEach((group, index) => {
    const keys = [group.input.id, ...group.input.factIds].map(normalizeKey).filter(Boolean);
    for (const key of keys) if (!refMap.has(key)) refMap.set(key, index);
  });
  const usedGroups = new Set<number>();
  const resolvedThemes: ResolvedSellingPointSummaryTheme[] = [];

  for (const [themeIndex, theme] of draft.themes.entries()) {
    const title = theme.title.trim();
    const detail = theme.detail.trim();
    const label = title || `第 ${themeIndex + 1} 个主题`;
    if (!title) return { ok: false, issue: `${label}缺少标题` };
    if (title.length > MAX_THEME_TITLE_LENGTH) return { ok: false, issue: `主题「${title}」标题过长` };
    if (!detail) return { ok: false, issue: `主题「${title}」缺少详解` };
    if (detail.length > MAX_THEME_DETAIL_LENGTH) return { ok: false, issue: `主题「${title}」详解过长` };
    const kind = normalizeKind(theme.kind);
    if (!kind) return { ok: false, issue: `主题「${title}」的分类无效：只能是 core 或 info_only` };
    const groupRefs = theme.groupIds.map(ref => ref.trim()).filter(Boolean);
    if (!groupRefs.length) return { ok: false, issue: `主题「${title}」缺少事实编号引用` };
    const themeGroups: number[] = [];
    for (const ref of groupRefs) {
      const groupIndex = refMap.get(normalizeKey(ref));
      if (groupIndex === undefined) return { ok: false, issue: `主题「${title}」引用了未知事实编号「${ref}」` };
      if (!themeGroups.includes(groupIndex)) themeGroups.push(groupIndex);
    }
    for (const groupIndex of themeGroups) {
      if (usedGroups.has(groupIndex)) {
        return { ok: false, issue: `事实编号「${groups[groupIndex]!.input.id}」被多个主题重复引用` };
      }
      usedGroups.add(groupIndex);
    }
    const members = themeGroups.flatMap(groupIndex => groups[groupIndex]!.members);
    const themeBasis = [productContext, basisOf(members)].filter(Boolean).join('\n');
    const titleIssue = validateClaimText(title, themeBasis, `主题「${title}」标题`);
    if (titleIssue) return { ok: false, issue: titleIssue };
    const detailIssue = validateClaimText(detail, themeBasis, `主题「${title}」详解`);
    if (detailIssue) return { ok: false, issue: detailIssue };

    const rawRequirements = theme.visibleRequirements ?? [];
    if (kind === 'info_only' && rawRequirements.length) {
      return { ok: false, issue: `仅资料主题「${title}」不能列可见画面要求` };
    }
    if (kind === 'core' && !rawRequirements.length) {
      return { ok: false, issue: `核心卖点「${title}」缺少可见画面要求` };
    }
    const visibleRequirements: Array<{ text: string; groupIndexes: number[] }> = [];
    for (const requirement of rawRequirements) {
      const text = requirement.text.trim();
      if (!text) return { ok: false, issue: `主题「${title}」的可见画面要求缺少文字` };
      if (text.length > MAX_REQUIREMENT_LENGTH) return { ok: false, issue: `主题「${title}」的可见画面要求过长` };
      let requirementGroups: number[];
      const referenced = (requirement.groupIds ?? []).map(ref => ref.trim()).filter(Boolean);
      if (!referenced.length) {
        requirementGroups = [...themeGroups];
      } else {
        requirementGroups = [];
        for (const ref of referenced) {
          const groupIndex = refMap.get(normalizeKey(ref));
          if (groupIndex === undefined || !themeGroups.includes(groupIndex)) {
            return { ok: false, issue: `主题「${title}」的可见画面要求引用了不属于该主题的事实编号「${ref}」` };
          }
          if (!requirementGroups.includes(groupIndex)) requirementGroups.push(groupIndex);
        }
      }
      const requirementBasis = [productContext, basisOf(requirementGroups.flatMap(groupIndex => groups[groupIndex]!.members))]
        .filter(Boolean).join('\n');
      const requirementIssue = validateClaimText(text, requirementBasis, `主题「${title}」的可见画面要求`);
      if (requirementIssue) return { ok: false, issue: requirementIssue };
      visibleRequirements.push({ text, groupIndexes: requirementGroups });
    }
    const conflict = checkNumericConflicts(
      [title, detail, ...visibleRequirements.map(requirement => requirement.text)].join('\n'), members, title);
    if (conflict) return { ok: false, issue: conflict };
    resolvedThemes.push({ title, detail, kind, groupIndexes: themeGroups, visibleRequirements });
  }

  const missing = groups.map((_, index) => index).filter(index => !usedGroups.has(index));
  if (missing.length) {
    return { ok: false, issue: `卖点归纳遗漏了事实编号：${missing.map(index => groups[index]!.input.id || `G${index + 1}`).join('、')}` };
  }
  const globalBasis = [productContext, basisOf(groups.flatMap(group => group.members))].filter(Boolean).join('\n');
  const productIssue = validateClaimText(draft.productSummary, globalBasis, '产品概括');
  if (productIssue) return { ok: false, issue: productIssue };
  return { ok: true, value: { productSummary: draft.productSummary, themes: resolvedThemes } };
}

/** 把已通过校验的草稿映射成存进版本报告的稳定摘要：主题/要求均获得版本内 UUID。 */
export function buildSellingPointSummary(resolved: ResolvedSellingPointSummaryDraft,
  groupFactIds: readonly (readonly string[])[], meta: {
    model: ViralSellingPointSummaryModelIdentity | null;
    generatedAt?: string;
  }): ViralSellingPointSummary {
  const unique = (values: readonly string[]): string[] => [...new Set(values)];
  return {
    version: VIRAL_SELLING_POINT_SUMMARY_VERSION,
    productSummary: resolved.productSummary,
    generatedAt: meta.generatedAt ?? new Date().toISOString(),
    model: meta.model ? { ...meta.model, ...(meta.model.executionScope ? { executionScope: meta.model.executionScope } : {}) } : null,
    themes: resolved.themes.map((theme, ordinal) => ({
      id: randomUUID(),
      ordinal,
      title: theme.title,
      detail: theme.detail,
      kind: theme.kind,
      factIds: unique(theme.groupIndexes.flatMap(index => groupFactIds[index] ?? [])),
      visibleRequirements: theme.visibleRequirements.map(requirement => ({
        id: randomUUID(),
        text: requirement.text,
        factIds: unique(requirement.groupIndexes.flatMap(index => groupFactIds[index] ?? [])),
      })),
    })),
  };
}

function parseSummaryModel(raw: unknown): ViralSellingPointSummaryModelIdentity | null {
  const record = asRecord(raw);
  if (!record) return null;
  if (typeof record.id !== 'string' || typeof record.name !== 'string' || typeof record.model !== 'string') return null;
  const executionScope = record.executionScope === 'external' || record.executionScope === 'company'
    ? record.executionScope : undefined;
  return { id: record.id, name: record.name, model: record.model, ...(executionScope ? { executionScope } : {}) };
}

/** 读取已保存摘要：未知版本或结构不符按「无摘要」处理，不猜语义、不改写数据库。 */
export function parseStoredSellingPointSummary(raw: unknown): ViralSellingPointSummary | null {
  const record = asRecord(raw);
  if (!record || record.version !== VIRAL_SELLING_POINT_SUMMARY_VERSION) return null;
  if (typeof record.productSummary !== 'string' || !record.productSummary.trim()) return null;
  if (!Array.isArray(record.themes) || !record.themes.length) return null;
  const themeIds = new Set<string>();
  const requirementIds = new Set<string>();
  const seenFactIds = new Set<string>();
  const themes: ViralSellingPointTheme[] = [];
  for (const [ordinal, item] of record.themes.entries()) {
    const theme = asRecord(item);
    if (!theme) return null;
    if (typeof theme.id !== 'string' || !theme.id || themeIds.has(theme.id)) return null;
    if (theme.ordinal !== ordinal) return null;
    if (typeof theme.title !== 'string' || !theme.title.trim()) return null;
    if (typeof theme.detail !== 'string' || !theme.detail.trim()) return null;
    if (theme.kind !== 'core' && theme.kind !== 'info_only') return null;
    if (!Array.isArray(theme.factIds) || !theme.factIds.length) return null;
    const factIds: string[] = [];
    for (const factId of theme.factIds) {
      if (typeof factId !== 'string' || !factId || seenFactIds.has(factId)) return null;
      seenFactIds.add(factId);
      factIds.push(factId);
    }
    if (!Array.isArray(theme.visibleRequirements)) return null;
    const visibleRequirements: ViralVisibleRequirement[] = [];
    for (const entry of theme.visibleRequirements) {
      const requirement = asRecord(entry);
      if (!requirement || typeof requirement.id !== 'string' || !requirement.id || requirementIds.has(requirement.id)) return null;
      if (typeof requirement.text !== 'string' || !requirement.text.trim()) return null;
      if (!Array.isArray(requirement.factIds) || !requirement.factIds.length) return null;
      const requirementFactIds: string[] = [];
      for (const factId of requirement.factIds) {
        if (typeof factId !== 'string' || !factId || !factIds.includes(factId)) return null;
        if (!requirementFactIds.includes(factId)) requirementFactIds.push(factId);
      }
      requirementIds.add(requirement.id);
      visibleRequirements.push({ id: requirement.id, text: requirement.text.trim(), factIds: requirementFactIds });
    }
    if (theme.kind === 'info_only' && visibleRequirements.length) return null;
    if (theme.kind === 'core' && !visibleRequirements.length) return null;
    themeIds.add(theme.id);
    themes.push({
      id: theme.id, ordinal, title: theme.title.trim(), detail: theme.detail.trim(), kind: theme.kind,
      factIds, visibleRequirements,
    });
  }
  return {
    version: VIRAL_SELLING_POINT_SUMMARY_VERSION,
    productSummary: record.productSummary.trim(),
    themes,
    generatedAt: typeof record.generatedAt === 'string' ? record.generatedAt : '',
    model: parseSummaryModel(record.model),
  };
}
