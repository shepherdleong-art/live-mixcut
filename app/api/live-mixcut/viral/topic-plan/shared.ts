/**
 * 工单 08 选题计划 HTTP 入口的请求体校验与归一化。
 *
 * 只做「形状/字段白名单/类型」校验，把领域语义（勾选事实、适用款式、候选画面、
 * 去重、乐观锁等）留给 `lib/live-mixcut/viral/topic-plan-store.ts`。
 * 所有非法输入统一抛 BatchDomainError('invalid_input') → HTTP 400。
 *
 * 字段白名单、必填/可空规则与错误文案都由同一份字段描述推导：
 * 新增/修改选题、内联人群、自定义人群共用 `PLAN_*` / `AUDIENCE_*` 描述表与通用校验函数，
 * 不再在 create/patch/audience 之间各抄一遍。
 */
import type { NextRequest } from 'next/server';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { readViralBody } from '../http';

export const TOPIC_SETTINGS_KEYS = [
  'platformCounts', 'durations', 'copies', 'templateEntryIdsByPlatform',
  'voiceMode', 'audienceMode', 'assignedAudienceIds',
] as const;

// ---------------------------------------------------------------------------
// 字段描述：一处声明 → 白名单与校验/文案共用
// ---------------------------------------------------------------------------

type PlanFieldMode = 'create' | 'patch';

/** 选题的必填文本字段：新增必须全带；修改只校验出现的字段。 */
const PLAN_TEXT_FIELDS = [
  ['platform', '平台'], ['scene', '生活场景'], ['painPoint', '具体痛点'], ['buyerQuestion', '买家问题'],
  ['primaryPointId', '主卖点'], ['howProductSolves', '产品解法'], ['benefit', '消费者利益'], ['angle', '切入角度'],
] as const;

/** 选题的文本数组字段（可省略；出现时必须是文本数组）。 */
const PLAN_LIST_FIELDS = [
  ['auxiliaryPointIds', '辅助卖点'], ['selectedFactIds', '选中事实'],
  ['candidateMaterialCodes', '候选镜头'], ['uncertainties', '不确定项'],
] as const;

/** 选题的可选字段：新增/修改都用同一套类型校验，标签按 create/patch 前缀拼。 */
const PLAN_OPTION_FIELDS = [
  { key: 'audienceId', label: '人群 id', kind: 'string' },
  { key: 'audience', label: '内联人群', kind: 'audience' },
  { key: 'templateEntryId', label: '模板', kind: 'nullableString' },
  { key: 'voiceMode', label: '声音方式', kind: 'string' },
  { key: 'locked', label: '锁定状态', kind: 'boolean' },
] as const;

const PLAN_FIELD_KEYS: readonly string[] = [
  ...PLAN_TEXT_FIELDS.map(([key]) => key),
  ...PLAN_LIST_FIELDS.map(([key]) => key),
  ...PLAN_OPTION_FIELDS.map(field => field.key),
];

/** 人群文本字段：内联人群、自定义人群新增与修改共用。 */
const AUDIENCE_TEXT_FIELDS = [
  ['scene', '场景'], ['painPoint', '痛点'], ['buyerQuestion', '买家问题'], ['angle', '切入角度'],
] as const;
const AUDIENCE_FIELD_KEYS: readonly string[] = [
  'name', ...AUDIENCE_TEXT_FIELDS.map(([key]) => key),
];
const AUDIENCE_PATCH_KEYS: readonly string[] = [...AUDIENCE_FIELD_KEYS, 'primaryPointId'];
const AUDIENCE_CREATE_BODY_KEYS: readonly string[] = ['expectedRevision', ...AUDIENCE_FIELD_KEYS, 'primaryPointId'];

export function topicExpectedRevision(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new BatchDomainError('invalid_input', '缺少有效的选题计划修订号（expectedRevision）');
  }
  return value;
}

export function topicRevisionOf(body: Record<string, unknown>): number {
  return topicExpectedRevision(body.expectedRevision);
}

/** DELETE 的期望修订可从 query 或 JSON 正文传入；两者都支持，避免前端客户端差异。 */
export async function topicDeleteRevision(request: NextRequest): Promise<number> {
  const rawQuery = request.nextUrl.searchParams.get('expectedRevision');
  if (rawQuery !== null && rawQuery !== '') {
    return topicExpectedRevision(Number(rawQuery));
  }
  if (request.body) {
    try {
      const body = await readViralBody(request, 16 * 1024);
      return topicExpectedRevision(body.expectedRevision);
    } catch (error) {
      if (error instanceof BatchDomainError && error.message.includes('修订号')) throw error;
    }
  }
  throw new BatchDomainError('invalid_input', '缺少有效的选题计划修订号（expectedRevision）');
}

export function topicObject(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BatchDomainError('invalid_input', message);
  }
  return value as Record<string, unknown>;
}

export function topicAllowedKeys(record: Record<string, unknown>, allowed: readonly string[], label: string): void {
  const unknown = Object.keys(record).filter(key => !allowed.includes(key));
  if (unknown.length) {
    throw new BatchDomainError('invalid_input', `${label}包含不支持的字段：${unknown.join('、')}`);
  }
}

export function topicOptionalString(value: unknown, label: string, options: { nullable?: boolean } = {}): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) {
    if (options.nullable) return null;
    throw new BatchDomainError('invalid_input', `${label}必须是文本`);
  }
  if (typeof value !== 'string') throw new BatchDomainError('invalid_input', `${label}必须是文本`);
  return value;
}

export function topicRequiredString(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new BatchDomainError('invalid_input', `${label}必须是文本`);
  return value;
}

export function topicOptionalStringArray(value: unknown, label: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw new BatchDomainError('invalid_input', `${label}必须是文本数组`);
  }
  return [...value] as string[];
}

export function topicOptionalBoolean(value: unknown, label: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw new BatchDomainError('invalid_input', `${label}必须是布尔值`);
  return value;
}

export function topicOptionalNumber(value: unknown, label: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new BatchDomainError('invalid_input', `${label}必须是数字`);
  return value;
}

// ---------------------------------------------------------------------------
// 通用字段校验
// ---------------------------------------------------------------------------

type TopicStringLabelOf = (key: string, label: string) => string;

/** 内联人群（plan.audience）与独立自定义人群共用的文本字段校验。 */
function copyAudienceTextFields(record: Record<string, unknown>, target: Record<string, unknown>,
  labelOf: TopicStringLabelOf, includePrimary = true): void {
  for (const [key, label] of AUDIENCE_TEXT_FIELDS) {
    if (record[key] === undefined) continue;
    target[key] = topicOptionalString(record[key], labelOf(key, label), { nullable: true });
  }
  if (includePrimary && record.primaryPointId !== undefined) {
    target.primaryPointId = topicOptionalString(record.primaryPointId, labelOf('primaryPointId', '主卖点'), { nullable: true });
  }
}

function optionalAudienceInput(value: unknown, label: string): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  const record = topicObject(value, `${label}必须是对象`);
  topicAllowedKeys(record, AUDIENCE_FIELD_KEYS, label);
  const out: Record<string, unknown> = {};
  if (record.name !== undefined) out.name = topicRequiredString(record.name, `${label}.name`);
  copyAudienceTextFields(record, out, key => `${label}.${key}`);
  return out;
}

/** 新增/修改选题共用的字段校验：白名单、必填文本、文本数组与可选字段一处维护。 */
function copyPlanFields(record: Record<string, unknown>, mode: PlanFieldMode): Record<string, unknown> {
  const prefix = mode === 'create' ? '新增选题' : '修改选题';
  const out: Record<string, unknown> = {};
  for (const [key, label] of PLAN_TEXT_FIELDS) {
    if (mode === 'patch' && record[key] === undefined) continue;
    out[key] = topicRequiredString(record[key], `${prefix}的${label}`);
  }
  for (const [key, label] of PLAN_LIST_FIELDS) {
    const value = topicOptionalStringArray(record[key], `${prefix}的${label}`);
    if (value !== undefined) out[key] = value;
  }
  for (const option of PLAN_OPTION_FIELDS) {
    if (record[option.key] === undefined) continue;
    const label = `${prefix}的${option.label}`;
    if (option.kind === 'audience') out[option.key] = optionalAudienceInput(record[option.key], label);
    else if (option.kind === 'boolean') out[option.key] = topicOptionalBoolean(record[option.key], label);
    else if (option.kind === 'nullableString') out[option.key] = topicOptionalString(record[option.key], label, { nullable: true });
    else out[option.key] = topicRequiredString(record[option.key], label);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 对外入口
// ---------------------------------------------------------------------------

export function topicPlanCreateFromBody(raw: unknown): {
  platform: string; audienceId?: string;
  audience?: { name?: string; scene?: string | null; painPoint?: string | null; buyerQuestion?: string | null; angle?: string | null };
  templateEntryId?: string | null; voiceMode?: string;
  scene: string; painPoint: string; buyerQuestion: string; primaryPointId: string;
  auxiliaryPointIds?: string[]; selectedFactIds?: string[]; howProductSolves: string; benefit: string; angle: string;
  candidateMaterialCodes?: string[]; uncertainties?: string[]; locked?: boolean;
} {
  const record = topicObject(raw, '缺少要新增的选题内容（plan）');
  topicAllowedKeys(record, PLAN_FIELD_KEYS, '新增选题');
  return copyPlanFields(record, 'create') as never;
}

export function topicPlanPatchFromBody(raw: unknown): Record<string, unknown> {
  const record = topicObject(raw, '缺少要修改的选题内容（patch）');
  topicAllowedKeys(record, PLAN_FIELD_KEYS, '修改选题');
  return copyPlanFields(record, 'patch');
}

export function topicSettingsPatchFromBody(raw: unknown): Record<string, unknown> {
  const record = topicObject(raw, '缺少要更新的选题设置（patch）');
  topicAllowedKeys(record, TOPIC_SETTINGS_KEYS, '选题设置');
  const patch: Record<string, unknown> = {};
  for (const key of ['platformCounts', 'durations', 'templateEntryIdsByPlatform'] as const) {
    if (record[key] !== undefined) patch[key] = topicObject(record[key], `选题设置的 ${key} 必须是对象`);
  }
  if (record.templateEntryIdsByPlatform && typeof record.templateEntryIdsByPlatform === 'object' && !Array.isArray(record.templateEntryIdsByPlatform)) {
    for (const [platform, ids] of Object.entries(record.templateEntryIdsByPlatform as Record<string, unknown>)) {
      if (!Array.isArray(ids) || ids.some(item => typeof item !== 'string')) {
        throw new BatchDomainError('invalid_input', `「${platform}」的模板列表必须是文本数组`);
      }
    }
  }
  if (record.copies !== undefined) patch.copies = topicOptionalNumber(record.copies, '每条出几份');
  if (record.voiceMode !== undefined) patch.voiceMode = topicRequiredString(record.voiceMode, '声音方式');
  if (record.audienceMode !== undefined) patch.audienceMode = topicRequiredString(record.audienceMode, '人群模式');
  const assigned = topicOptionalStringArray(record.assignedAudienceIds, '指定人群集合');
  if (assigned !== undefined) patch.assignedAudienceIds = assigned;
  return patch;
}

export function topicAudienceCreateFromBody(body: Record<string, unknown>): {
  expectedRevision: number; name: string; scene?: string; painPoint?: string;
  buyerQuestion?: string; angle?: string; primaryPointId?: string | null;
} {
  topicAllowedKeys(body, AUDIENCE_CREATE_BODY_KEYS, '新增自定义人群');
  const out: Record<string, unknown> = {
    expectedRevision: topicRevisionOf(body),
    name: topicRequiredString(body.name, '人群名称'),
  };
  copyAudienceTextFields(body, out, (_key, label) => `人群${label}`);
  return out as never;
}

export function topicAudiencePatchFromBody(raw: unknown): {
  name?: string; scene?: string | null; painPoint?: string | null;
  buyerQuestion?: string | null; angle?: string | null; primaryPointId?: string | null;
} {
  const record = topicObject(raw, '缺少要修改的人群资料（patch）');
  topicAllowedKeys(record, AUDIENCE_PATCH_KEYS, '修改自定义人群');
  const patch: Record<string, unknown> = {};
  if (record.name !== undefined) patch.name = topicRequiredString(record.name, '人群名称');
  copyAudienceTextFields(record, patch, (_key, label) => `人群${label}`);
  return patch as never;
}

export function topicAudienceAssignmentsFromBody(raw: unknown): Array<{ planId: string; audienceId: string }> {
  if (!Array.isArray(raw)) throw new BatchDomainError('invalid_input', 'audienceAssignments 必须是数组');
  return raw.map((item, index) => {
    const record = topicObject(item, `audienceAssignments[${index}] 必须是对象`);
    topicAllowedKeys(record, ['planId', 'audienceId'], `audienceAssignments[${index}]`);
    return {
      planId: topicRequiredString(record.planId, `audienceAssignments[${index}].planId`),
      audienceId: topicRequiredString(record.audienceId, `audienceAssignments[${index}].audienceId`),
    };
  });
}
