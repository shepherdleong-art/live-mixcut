/**
 * 工单 08 选题计划 HTTP 入口的请求体校验与归一化。
 *
 * 只做「形状/字段白名单/类型」校验，把领域语义（勾选事实、适用款式、候选画面、
 * 去重、乐观锁等）留给 `lib/live-mixcut/viral/topic-plan-store.ts`。
 * 所有非法输入统一抛 BatchDomainError('invalid_input') → HTTP 400。
 */
import type { NextRequest } from 'next/server';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { readViralBody } from '../http';

export const TOPIC_SETTINGS_KEYS = [
  'platformCounts', 'durations', 'copies', 'templateEntryIdsByPlatform',
  'voiceMode', 'audienceMode', 'assignedAudienceIds',
] as const;

const AUDIENCE_FIELDS = ['name', 'scene', 'painPoint', 'buyerQuestion', 'angle'] as const;
const AUDIENCE_PATCH_KEYS = [...AUDIENCE_FIELDS, 'primaryPointId'] as const;
const PLAN_CREATE_KEYS = [
  'platform', 'audienceId', 'audience', 'templateEntryId', 'voiceMode',
  'scene', 'painPoint', 'buyerQuestion', 'primaryPointId', 'auxiliaryPointIds', 'selectedFactIds',
  'howProductSolves', 'benefit', 'angle', 'candidateMaterialCodes', 'uncertainties', 'locked',
] as const;
const PLAN_PATCH_KEYS = [
  ...PLAN_CREATE_KEYS,
] as const;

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

function optionalAudienceInput(value: unknown, label: string): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  const record = topicObject(value, `${label}必须是对象`);
  topicAllowedKeys(record, AUDIENCE_FIELDS, label);
  const out: Record<string, unknown> = {};
  if (record.name !== undefined) out.name = topicRequiredString(record.name, `${label}.name`);
  for (const key of ['scene', 'painPoint', 'buyerQuestion', 'angle'] as const) {
    if (record[key] !== undefined) out[key] = topicOptionalString(record[key], `${label}.${key}`, { nullable: true });
  }
  return out;
}

export function topicPlanCreateFromBody(raw: unknown): {
  platform: string; audienceId?: string;
  audience?: { name?: string; scene?: string | null; painPoint?: string | null; buyerQuestion?: string | null; angle?: string | null };
  templateEntryId?: string | null; voiceMode?: string;
  scene: string; painPoint: string; buyerQuestion: string; primaryPointId: string;
  auxiliaryPointIds?: string[]; selectedFactIds?: string[]; howProductSolves: string; benefit: string; angle: string;
  candidateMaterialCodes?: string[]; uncertainties?: string[]; locked?: boolean;
} {
  const record = topicObject(raw, '缺少要新增的选题内容（plan）');
  topicAllowedKeys(record, PLAN_CREATE_KEYS, '新增选题');
  const plan: Record<string, unknown> = {
    platform: topicRequiredString(record.platform, '新增选题的平台'),
    scene: topicRequiredString(record.scene, '新增选题的生活场景'),
    painPoint: topicRequiredString(record.painPoint, '新增选题的具体痛点'),
    buyerQuestion: topicRequiredString(record.buyerQuestion, '新增选题的买家问题'),
    primaryPointId: topicRequiredString(record.primaryPointId, '新增选题的主卖点'),
    howProductSolves: topicRequiredString(record.howProductSolves, '新增选题的产品解法'),
    benefit: topicRequiredString(record.benefit, '新增选题的消费者利益'),
    angle: topicRequiredString(record.angle, '新增选题的切入角度'),
  };
  if (record.audienceId !== undefined) plan.audienceId = topicRequiredString(record.audienceId, '新增选题的人群 id');
  const audience = optionalAudienceInput(record.audience, '新增选题的内联人群');
  if (audience) plan.audience = audience;
  if (record.templateEntryId !== undefined) plan.templateEntryId = topicOptionalString(record.templateEntryId, '新增选题的模板', { nullable: true });
  if (record.voiceMode !== undefined) plan.voiceMode = topicRequiredString(record.voiceMode, '新增选题的声音方式');
  for (const [key, label] of [
    ['auxiliaryPointIds', '新增选题的辅助卖点'], ['selectedFactIds', '新增选题的选中事实'],
    ['candidateMaterialCodes', '新增选题的候选镜头'], ['uncertainties', '新增选题的不确定项'],
  ] as const) {
    const value = topicOptionalStringArray(record[key], label);
    if (value !== undefined) plan[key] = value;
  }
  const locked = topicOptionalBoolean(record.locked, '新增选题的锁定状态');
  if (locked !== undefined) plan.locked = locked;
  return plan as never;
}

export function topicPlanPatchFromBody(raw: unknown): Record<string, unknown> {
  const record = topicObject(raw, '缺少要修改的选题内容（patch）');
  topicAllowedKeys(record, PLAN_PATCH_KEYS, '修改选题');
  const patch: Record<string, unknown> = {};
  if (record.platform !== undefined) patch.platform = topicRequiredString(record.platform, '修改选题的平台');
  if (record.audienceId !== undefined) patch.audienceId = topicRequiredString(record.audienceId, '修改选题的人群 id');
  const audience = optionalAudienceInput(record.audience, '修改选题的内联人群');
  if (audience) patch.audience = audience;
  for (const [key, label] of [
    ['scene', '生活场景'], ['painPoint', '具体痛点'], ['buyerQuestion', '买家问题'],
    ['primaryPointId', '主卖点'], ['howProductSolves', '产品解法'], ['benefit', '消费者利益'], ['angle', '切入角度'],
  ] as const) {
    if (record[key] !== undefined) patch[key] = topicRequiredString(record[key], `修改选题的${label}`);
  }
  for (const [key, label] of [
    ['auxiliaryPointIds', '辅助卖点'], ['selectedFactIds', '选中事实'],
    ['candidateMaterialCodes', '候选镜头'], ['uncertainties', '不确定项'],
  ] as const) {
    const value = topicOptionalStringArray(record[key], `修改选题的${label}`);
    if (value !== undefined) patch[key] = value;
  }
  if (record.templateEntryId !== undefined) patch.templateEntryId = topicOptionalString(record.templateEntryId, '修改选题的模板', { nullable: true });
  if (record.voiceMode !== undefined) patch.voiceMode = topicRequiredString(record.voiceMode, '修改选题的声音方式');
  const locked = topicOptionalBoolean(record.locked, '修改选题的锁定状态');
  if (locked !== undefined) patch.locked = locked;
  return patch;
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
  topicAllowedKeys(body, ['expectedRevision', 'name', 'scene', 'painPoint', 'buyerQuestion', 'angle', 'primaryPointId'], '新增自定义人群');
  const out: Record<string, unknown> = {
    expectedRevision: topicRevisionOf(body),
    name: topicRequiredString(body.name, '人群名称'),
  };
  for (const [key, label] of [['scene', '人群场景'], ['painPoint', '人群痛点'], ['buyerQuestion', '人群买家问题'], ['angle', '人群切入角度']] as const) {
    if (body[key] !== undefined) out[key] = topicOptionalString(body[key], label, { nullable: true });
  }
  if (body.primaryPointId !== undefined) out.primaryPointId = topicOptionalString(body.primaryPointId, '人群主卖点', { nullable: true });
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
  for (const [key, label] of [['scene', '人群场景'], ['painPoint', '人群痛点'], ['buyerQuestion', '人群买家问题'], ['angle', '人群切入角度']] as const) {
    if (record[key] !== undefined) patch[key] = topicOptionalString(record[key], label, { nullable: true });
  }
  if (record.primaryPointId !== undefined) patch.primaryPointId = topicOptionalString(record.primaryPointId, '人群主卖点', { nullable: true });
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
