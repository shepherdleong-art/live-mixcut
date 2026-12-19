/**
 * 方案 C 定向首轮画面分析的版本化证据（工单 03）。
 *
 * 基础画面观察仍按内容身份共享；这里只负责「针对某一版卖点库的可见画面要求」的逐项证据。
 * 证据与卖点库 ID/版本、摘要/需求指纹、模型与配置指纹绑定；换库版本、改需求文字或换模型/配置
 * 后旧结论文本不能复用，只能作为历史条目按当时的绑定读取。
 *
 * 模型输出一律先经过确定性归一化与 fail-closed 校验：
 * - 未知 requirementId 不进入要求列表、不计为证实；
 * - 越界、重复、非法图号或缺少图号的 supported/partial 降为 uncertain 并写明原因；
 * - 轻抚≠叩击/敲击、拉开≠拉合等反方向/类型不符不能判为证实；
 * - 证据时间由程序按实际抽到的图号时间回填，不信任模型自报时间；
 * - 只有 status==="supported" 且带合法图号证据才算已证实，其余只可作候选/待确认。
 */
import { createHash } from 'node:crypto';
import type { ViralSellingPointSummary } from '../viral/selling-point-summary.ts';

export const MATERIAL_SELLING_POINT_VISION_METHOD = 'material-selling-point-vision/1' as const;
export const MATERIAL_SELLING_POINT_EVIDENCE_VERSION = 'material-selling-point-evidence/1' as const;
export const MATERIAL_SELLING_POINT_EVIDENCE_SET_VERSION = 'material-selling-point-evidence-set/1' as const;
export const MATERIAL_SELLING_POINT_VISION_CONTEXT_VERSION = 'material-selling-point-vision-context/1' as const;
export const MATERIAL_SELLING_POINT_SAMPLE_COUNT = 10;
export const MATERIAL_SELLING_POINT_SAMPLE_METHOD = 'uniform-first-last/1' as const;

export type SellingPointEvidenceStatus = 'supported' | 'partial' | 'uncertain' | 'unsupported';

export const SELLING_POINT_EVIDENCE_STATUSES: readonly SellingPointEvidenceStatus[] = [
  'supported', 'partial', 'uncertain', 'unsupported',
];

function sha256(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export interface SellingPointVisionRequirement {
  id: string;
  themeId: string;
  themeTitle: string;
  text: string;
}

export interface SellingPointVisionContext {
  version: typeof MATERIAL_SELLING_POINT_VISION_CONTEXT_VERSION;
  libraryId: string;
  libraryRevision: number;
  summaryVersion: string;
  summaryFingerprint: string;
  requirementsFingerprint: string;
  requirements: SellingPointVisionRequirement[];
}

/**
 * 从已核验并发布的卖点摘要构造定向视觉上下文：全部可见画面要求都带入（与勾选无关，
 * 只改勾选不改变这个上下文）。字体/展示名（主题标题、产品名）和勾选不进入指纹；
 * 需求 ID、所属主题 ID、需求文字与摘要版本进入指纹。
 */
export function buildSellingPointVisionContext(input: {
  libraryId: string;
  libraryRevision: number;
  summary: ViralSellingPointSummary;
}): SellingPointVisionContext {
  const requirements: SellingPointVisionRequirement[] = [];
  for (const theme of input.summary.themes) {
    for (const requirement of theme.visibleRequirements) {
      requirements.push({
        id: requirement.id, themeId: theme.id, themeTitle: theme.title, text: requirement.text,
      });
    }
  }
  const fingerprintSource = requirements.map(item => ({ id: item.id, themeId: item.themeId, text: item.text }));
  const requirementsFingerprint = sha256(JSON.stringify(fingerprintSource));
  const summaryFingerprint = sha256(JSON.stringify({ version: input.summary.version, requirements: fingerprintSource }));
  return {
    version: MATERIAL_SELLING_POINT_VISION_CONTEXT_VERSION,
    libraryId: input.libraryId,
    libraryRevision: input.libraryRevision,
    summaryVersion: input.summary.version,
    summaryFingerprint,
    requirementsFingerprint,
    requirements,
  };
}

export interface SellingPointVisionModelIdentity {
  providerId: string;
  model: string;
  executionScope?: string;
  configFingerprint: string;
}

export interface SellingPointVisionModelLike {
  id: string;
  model: string;
  executionScope?: string | null;
  imageCapacity?: { maxImages: number; maxEncodedBytes: number } | null;
  visionConfigFingerprint?: string | null;
}

/** 模型/配置指纹：只含影响画面证据的配置（方法、采样规格、容量、显式配置），不含展示名。 */
export function sellingPointVisionConfigFingerprint(model: SellingPointVisionModelLike): string {
  return sha256(JSON.stringify({
    method: MATERIAL_SELLING_POINT_VISION_METHOD,
    sample: { count: MATERIAL_SELLING_POINT_SAMPLE_COUNT, method: MATERIAL_SELLING_POINT_SAMPLE_METHOD },
    imageCapacity: model.imageCapacity
      ? { maxImages: model.imageCapacity.maxImages, maxEncodedBytes: model.imageCapacity.maxEncodedBytes }
      : null,
    config: model.visionConfigFingerprint ?? null,
  }));
}

export function sellingPointVisionModelIdentity(model: SellingPointVisionModelLike): SellingPointVisionModelIdentity {
  return {
    providerId: model.id,
    model: model.model,
    ...(model.executionScope ? { executionScope: model.executionScope } : {}),
    configFingerprint: sellingPointVisionConfigFingerprint(model),
  };
}

export function sellingPointVisionBindingKey(context: SellingPointVisionContext,
  identity: SellingPointVisionModelIdentity): string {
  return sha256(JSON.stringify({
    version: context.version,
    libraryId: context.libraryId,
    libraryRevision: context.libraryRevision,
    summaryVersion: context.summaryVersion,
    summaryFingerprint: context.summaryFingerprint,
    requirementsFingerprint: context.requirementsFingerprint,
    model: {
      providerId: identity.providerId,
      model: identity.model,
      ...(identity.executionScope ? { executionScope: identity.executionScope } : {}),
      configFingerprint: identity.configFingerprint,
    },
  }));
}

/** 定向视觉请求（上下文 + 模型身份 + 绑定键）；一次请求只调用一次视觉模型。 */
export interface SellingPointVisionRequest {
  context: SellingPointVisionContext;
  model: SellingPointVisionModelIdentity;
  bindingKey: string;
}

export function sellingPointVisionRequest(context: SellingPointVisionContext,
  model: SellingPointVisionModelLike): SellingPointVisionRequest {
  const identity = sellingPointVisionModelIdentity(model);
  return { context, model: identity, bindingKey: sellingPointVisionBindingKey(context, identity) };
}

export interface SellingPointRequirementEvidence {
  requirementId: string;
  themeId: string;
  requirementText: string;
  /** 只有 supported 且带合法图号证据才算已证实；partial/uncertain 仅可作候选/待确认。 */
  status: SellingPointEvidenceStatus;
  seen: boolean;
  /** 本次首轮请求里的 1-based 图号；必须落在实际发出的图片数量内且不重复。 */
  evidenceFrames: number[];
  /** 与 evidenceFrames 一一对应的原片时间（由程序按抽到帧的时间回填，不信模型自报）。 */
  evidenceTimesUs: number[];
  subject: string | null;
  part: string | null;
  direction: string | null;
  observedAction: string | null;
  result: string | null;
  reason: string;
  uncertainReasons: string[];
}

export interface MaterialSellingPointEvidence {
  version: typeof MATERIAL_SELLING_POINT_EVIDENCE_VERSION;
  method: typeof MATERIAL_SELLING_POINT_VISION_METHOD;
  /** 卖点库版本/摘要/需求指纹 + 模型/配置的确定性绑定键。 */
  bindingKey: string;
  libraryId: string;
  libraryRevision: number;
  summaryVersion: string;
  summaryFingerprint: string;
  requirementsFingerprint: string;
  model: SellingPointVisionModelIdentity;
  frameCount: number;
  /** 这次首轮请求实际发出的独立分图时间（原片微秒；代理分析经 analysisClock 映射）。 */
  frameTimesUs: number[];
  requirements: SellingPointRequirementEvidence[];
  /** 归一化/校验时发现的问题（未知要求 ID、非法图号等），只作审计，不当作证据。 */
  issues: string[];
}

export interface MaterialSellingPointEvidenceSet {
  version: typeof MATERIAL_SELLING_POINT_EVIDENCE_SET_VERSION;
  entries: MaterialSellingPointEvidence[];
}

function plainObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function textField(record: Record<string, unknown>, keys: readonly string[], limit = 400): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, limit);
  }
  return null;
}

function stringList(value: unknown, limit = 16): string[] {
  if (value === undefined || value === null) return [];
  const items = Array.isArray(value) ? value : [value];
  const result: string[] = [];
  for (const item of items) {
    const text = typeof item === 'string' ? item.trim() : '';
    if (text && !result.includes(text) && result.length < limit) result.push(text.slice(0, 240));
  }
  return result;
}

function normalizeStatus(value: unknown): SellingPointEvidenceStatus | null {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
  const compact = key.replace(/_/g, '');
  if (['supported', 'support', 'yes', 'true', 'confirmed', 'hit', 'match', 'pass',
    '支持', '已支持', '支持要求', '命中', '已命中', '已证实', '证实', '看到', '已看到'].includes(compact)) return 'supported';
  if (['partial', 'partly', 'part', 'partialsupported', '部分', '部分支持', '部分匹配', '部分看到'].includes(compact)) return 'partial';
  if (['uncertain', 'pending', 'unknown', 'unclear', '待确认', '不确定', '无法确认', '存疑', '待核对'].includes(compact)) return 'uncertain';
  if (['unsupported', 'no', 'false', 'notseen', 'notsupported', 'miss', 'missed',
    '不支持', '未看到', '未见', '缺镜', '未命中', '未证实', '不可见'].includes(compact)) return 'unsupported';
  return null;
}

const EVIDENCE_FRAME_KEYS = [
  'evidenceFrames', 'evidence_frames', 'frames', 'frameIds', 'frame_ids',
  'imageIds', 'image_ids', 'imageNumbers', 'image_numbers', 'evidenceImageNumbers', 'evidence_images',
] as const;

/** 证据中的疑点/不符描述：出现这些词的 supported/partial 不能维持为证实。 */
export const SELLING_POINT_DOUBT_REASON_PATTERN = /遮挡|看不清|模糊|未看清|不够清晰|方向不明|方向不能确认|无法确认|不能确认|不确定|存疑|不符|相反|反方向|景别(?:不符|不对|不够|过)|部位(?:不符|不对)|主体(?:不符|不对)|不是同一|另一款|不同款/;

interface ActionDirectionPair { label: string; a: readonly string[]; b: readonly string[] }

/** 只能按画面实际动作方向判定的互斥对；轻抚/抚摸不等于叩击/敲击/拍打。 */
const ACTION_DIRECTION_PAIRS: readonly ActionDirectionPair[] = [
  { label: '拉开与拉合', a: ['拉开', '打开', '推开'], b: ['拉合', '合上', '关上', '关闭', '闭合', '拉拢', '推合'] },
  { label: '放入与取出', a: ['放入', '放进', '装入', '塞入', '放到'], b: ['取出', '拿出', '取走', '拿走', '抽出', '掏出'] },
  { label: '坐下与起身', a: ['坐下', '坐入', '落座', '坐到', '坐上'], b: ['起身', '站起', '站起来', '起立', '离开座位'] },
  { label: '轻抚与叩击', a: ['轻抚', '抚摸', '轻摸', '轻触', '摩挲'], b: ['叩击', '敲击', '拍打', '捶打', '敲打', '叩打', '重拍', '敲', '捶'] },
];

export function actionDirectionCheck(requirementText: string,
  observedText: string): { kind: 'contradiction' | 'uncertain'; reason: string } | null {
  const req = requirementText;
  const obs = observedText.trim();
  if (!obs) {
    for (const pair of ACTION_DIRECTION_PAIRS) {
      const reqA = pair.a.some(term => req.includes(term));
      const reqB = pair.b.some(term => req.includes(term));
      if (reqA !== reqB) {
        return { kind: 'uncertain', reason: `方向不明：要求「${requirementText}」需要明确的可视动作方向，证据未给出动作或方向` };
      }
    }
    return null;
  }
  for (const pair of ACTION_DIRECTION_PAIRS) {
    const reqA = pair.a.some(term => req.includes(term));
    const reqB = pair.b.some(term => req.includes(term));
    const obsA = pair.a.some(term => obs.includes(term));
    const obsB = pair.b.some(term => obs.includes(term));
    if (reqA && !reqB) {
      if (obsB && !obsA) {
        return { kind: 'contradiction', reason: `画面动作方向相反（${pair.label}）：要求「${requirementText}」，画面观察到「${observedText}」，反方向不能替代要求动作` };
      }
      if (obsA && obsB) {
        return { kind: 'uncertain', reason: `动作方向表述冲突（${pair.label}）：要求「${requirementText}」，画面描述「${observedText}」同时含两侧动作` };
      }
      if (!obsA && !obsB) {
        return { kind: 'uncertain', reason: `方向不明：要求「${requirementText}」需要明确方向，证据未说明属于${pair.label}的哪一侧` };
      }
    } else if (reqB && !reqA) {
      if (obsA && !obsB) {
        return { kind: 'contradiction', reason: `画面动作方向相反（${pair.label}）：要求「${requirementText}」，画面观察到「${observedText}」，反方向不能替代要求动作` };
      }
      if (obsA && obsB) {
        return { kind: 'uncertain', reason: `动作方向表述冲突（${pair.label}）：要求「${requirementText}」，画面描述「${observedText}」同时含两侧动作` };
      }
      if (!obsA && !obsB) {
        return { kind: 'uncertain', reason: `方向不明：要求「${requirementText}」需要明确方向，证据未说明属于${pair.label}的哪一侧` };
      }
    }
  }
  return null;
}

function parseFrameRefs(value: unknown): { frames: number[]; problems: string[] } {
  const problems: string[] = [];
  if (value === undefined || value === null) return { frames: [], problems };
  if (!Array.isArray(value)) return { frames: [], problems: ['证据图号不是数组'] };
  const frames: number[] = [];
  const seen = new Set<number>();
  for (const item of value) {
    let parsed: number | null = null;
    if (typeof item === 'number') parsed = item;
    else if (typeof item === 'string' && /^\d+$/.test(item.trim())) parsed = Number(item.trim());
    if (parsed === null || !Number.isSafeInteger(parsed)) {
      problems.push(`证据图号非法「${String(item)}」`);
      continue;
    }
    if (seen.has(parsed)) {
      problems.push(`证据图号重复：${parsed}`);
      continue;
    }
    seen.add(parsed);
    frames.push(parsed);
  }
  return { frames, problems };
}

function firstFrameValue(record: Record<string, unknown>): unknown {
  for (const key of EVIDENCE_FRAME_KEYS) {
    if (record[key] !== undefined) return record[key];
  }
  return undefined;
}

export interface NormalizeSellingPointEvidenceInput {
  request: SellingPointVisionRequest;
  frames: readonly { index: number; timeUs: number }[];
}

/**
 * 把模型返回的 sellingPointEvidence 归一化为按上下文要求逐项覆盖的确定性证据。
 * 所有已知要求都会有一条记录；模型省略、未知编号、非法图号、反向动作或存在疑点都不会被当作已证实。
 */
export function normalizeSellingPointVisionEvidence(raw: unknown,
  input: NormalizeSellingPointEvidenceInput): MaterialSellingPointEvidence {
  const { request, frames } = input;
  const issues: string[] = [];
  const addIssue = (message: string): void => {
    if (!issues.includes(message) && issues.length < 64) issues.push(message);
  };
  let rawList: unknown[] = [];
  if (Array.isArray(raw)) rawList = raw;
  else if (raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>;
    for (const key of ['sellingPointEvidence', 'sellingPointEvidenceItems', 'requirementEvidence',
      'visibleRequirementEvidence', 'requirements', 'evidence', 'items', 'results']) {
      const value = record[key];
      if (Array.isArray(value)) { rawList = value; break; }
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        rawList = Object.values(value as Record<string, unknown>);
        break;
      }
    }
  }
  if (raw === undefined || raw === null) addIssue('模型未返回卖点证据');
  else if (!rawList.length) addIssue('模型返回的卖点证据为空');

  const knownById = new Map(request.context.requirements.map(requirement => [requirement.id, requirement]));
  const rawById = new Map<string, Record<string, unknown>>();
  for (const [position, item] of rawList.slice(0, 128).entries()) {
    const record = plainObject(item);
    if (!record) { addIssue(`第 ${position + 1} 项卖点证据不是对象`); continue; }
    const requirementId = textField(record, ['requirementId', 'requirement_id', 'requirementID', 'requirement', 'reqId', 'id', 'pointId'], 120);
    if (!requirementId) { addIssue(`第 ${position + 1} 项卖点证据缺少要求编号`); continue; }
    if (!knownById.has(requirementId)) { addIssue(`未知卖点要求编号「${requirementId}」`); continue; }
    if (rawById.has(requirementId)) {
      addIssue(`卖点要求「${requirementId}」返回了重复证据项`);
      rawById.set(requirementId, { __duplicate: true });
      continue;
    }
    rawById.set(requirementId, record);
  }

  const requirements: SellingPointRequirementEvidence[] = request.context.requirements.map(requirement => {
    const record = rawById.get(requirement.id);
    const base: SellingPointRequirementEvidence = {
      requirementId: requirement.id,
      themeId: requirement.themeId,
      requirementText: requirement.text,
      status: 'uncertain',
      seen: false,
      evidenceFrames: [],
      evidenceTimesUs: [],
      subject: null,
      part: null,
      direction: null,
      observedAction: null,
      result: null,
      reason: '模型未返回该可见要求的证据',
      uncertainReasons: [],
    };
    if (!record) return base;
    if (record.__duplicate === true) {
      return {
        ...base,
        reason: '模型对同一要求返回了重复证据项，结论不计为已证实',
        uncertainReasons: ['重复证据项'],
      };
    }
    let status = normalizeStatus(
      record.status ?? record.verdict ?? record.supportStatus ?? record.support ?? record.supportLevel ?? record.level,
    );
    if (!status) {
      addIssue(`卖点要求「${requirement.id}」的状态无法识别，按待确认处理`);
      status = 'uncertain';
    }
    const subject = textField(record, ['subject', '主体', '対象'], 120);
    const part = textField(record, ['part', 'bodyPart', 'component', '部位', '部件'], 120);
    const direction = textField(record, ['direction', '动作方向', '方向'], 120);
    const observedAction = textField(record, ['observedAction', 'observed_action', 'observed', 'action', '动作'], 160);
    const result = textField(record, ['result', 'outcome', '结果'], 160);
    const reasonText = (textField(record, ['reason', 'explanation', 'note', '依据', '理由'], 500) ?? '').trim();
    const declaredSeen = typeof record.seen === 'boolean' ? record.seen
      : (typeof record.visible === 'boolean' ? record.visible : null);
    const reasons: string[] = stringList(
      record.uncertainReasons ?? record.uncertain_reasons ?? record.doubts ?? record.risks ?? record.uncertainties ?? record.疑点,
    );
    const addReason = (message: string): void => {
      if (message && !reasons.includes(message)) reasons.push(message);
    };
    const prefixReasons: string[] = [];

    const parsedFrames = parseFrameRefs(firstFrameValue(record));
    const frameProblems = [...parsedFrames.problems];
    const validFrames: number[] = [];
    for (const frameNumber of parsedFrames.frames) {
      if (!Number.isSafeInteger(frameNumber) || frameNumber < 1 || frameNumber > frames.length) {
        frameProblems.push(`证据图号越界：${frameNumber} 不在本次 1～${frames.length} 张图内`);
      } else if (!validFrames.includes(frameNumber)) {
        validFrames.push(frameNumber);
      }
    }
    let finalStatus: SellingPointEvidenceStatus = status;
    let finalFrames: number[] = validFrames;
    if (frameProblems.length) {
      for (const problem of frameProblems) addIssue(`卖点要求「${requirement.id}」：${problem}`);
      finalFrames = [];
      if (finalStatus === 'supported' || finalStatus === 'partial') finalStatus = 'uncertain';
      addReason(frameProblems.join('；'));
      prefixReasons.push('证据图号无效，已按待确认处理');
    }
    if ((finalStatus === 'supported' || finalStatus === 'partial') && finalFrames.length === 0) {
      finalStatus = 'uncertain';
      const message = '缺少可追溯的画面证据图号';
      addReason(message);
      prefixReasons.push(message);
    }
    if ((finalStatus === 'supported' || finalStatus === 'partial') && reasons.length > 0) {
      finalStatus = 'uncertain';
      prefixReasons.push(`存在疑点：${reasons.join('；')}`);
    }
    if ((finalStatus === 'supported' || finalStatus === 'partial') && SELLING_POINT_DOUBT_REASON_PATTERN.test(reasonText)) {
      finalStatus = 'uncertain';
      const message = `证据说明含遮挡/方向/不符等疑点，不能判为证实：${reasonText}`;
      addReason(message);
      prefixReasons.push(message);
    }
    if (finalStatus === 'supported' || finalStatus === 'partial') {
      const observedText = [observedAction, direction, result]
        .filter((value): value is string => Boolean(value && value.trim())).join('；');
      const directionProblem = actionDirectionCheck(requirement.text, observedText);
      if (directionProblem) {
        addIssue(`卖点要求「${requirement.id}」：${directionProblem.reason}`);
        addReason(directionProblem.reason);
        prefixReasons.push(directionProblem.reason);
        if (directionProblem.kind === 'contradiction') finalStatus = 'unsupported';
        else finalStatus = 'uncertain';
      }
    }
    const evidenceTimesUs = finalFrames.map(frameNumber => frames[frameNumber - 1]!.timeUs);
    let seen = declaredSeen ?? (status === 'supported' || status === 'partial');
    if (finalStatus === 'unsupported' || finalFrames.length === 0) seen = false;
    const uncertainReasons = [...new Set(reasons)].slice(0, 16);
    const fullReason = [...new Set([reasonText, ...prefixReasons, ...reasons])]
      .filter(Boolean).join('；').slice(0, 600);
    return {
      requirementId: requirement.id,
      themeId: requirement.themeId,
      requirementText: requirement.text,
      status: finalStatus,
      seen,
      evidenceFrames: finalFrames,
      evidenceTimesUs,
      subject,
      part,
      direction,
      observedAction,
      result,
      reason: fullReason || (finalStatus === 'uncertain' && !reasonText ? '证据不足，待确认' : ''),
      uncertainReasons,
    };
  });

  return {
    version: MATERIAL_SELLING_POINT_EVIDENCE_VERSION,
    method: MATERIAL_SELLING_POINT_VISION_METHOD,
    bindingKey: request.bindingKey,
    libraryId: request.context.libraryId,
    libraryRevision: request.context.libraryRevision,
    summaryVersion: request.context.summaryVersion,
    summaryFingerprint: request.context.summaryFingerprint,
    requirementsFingerprint: request.context.requirementsFingerprint,
    model: { ...request.model },
    frameCount: frames.length,
    frameTimesUs: frames.map(frame => frame.timeUs),
    requirements,
    issues,
  };
}

function finiteInteger(value: unknown, min = 0): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min ? value : null;
}

function finiteNonNegative(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
}

function strictStringArray(value: unknown, limit = 64): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > limit) return null;
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') return null;
    result.push(item);
  }
  return result;
}

function readStoredEvidence(raw: unknown): MaterialSellingPointEvidence | null {
  const record = plainObject(raw);
  if (!record) return null;
  if (record.version !== MATERIAL_SELLING_POINT_EVIDENCE_VERSION || record.method !== MATERIAL_SELLING_POINT_VISION_METHOD) return null;
  const bindingKey = textField(record, ['bindingKey'], 200);
  const libraryId = textField(record, ['libraryId'], 200);
  const libraryRevision = finiteInteger(record.libraryRevision, 1);
  const summaryVersion = textField(record, ['summaryVersion'], 120);
  const summaryFingerprint = textField(record, ['summaryFingerprint'], 200);
  const requirementsFingerprint = textField(record, ['requirementsFingerprint'], 200);
  if (!bindingKey || !libraryId || libraryRevision === null || !summaryVersion || !summaryFingerprint || !requirementsFingerprint) return null;
  const modelRecord = plainObject(record.model);
  if (!modelRecord) return null;
  const providerId = textField(modelRecord, ['providerId'], 200);
  const modelName = textField(modelRecord, ['model'], 200);
  const configFingerprint = textField(modelRecord, ['configFingerprint'], 200);
  if (!providerId || !modelName || !configFingerprint) return null;
  const executionScope = typeof modelRecord.executionScope === 'string' && modelRecord.executionScope.trim()
    ? modelRecord.executionScope.trim().slice(0, 80) : undefined;
  const frameCount = finiteInteger(record.frameCount, 1);
  if (frameCount === null || frameCount > 64) return null;
  if (!Array.isArray(record.frameTimesUs) || record.frameTimesUs.length !== frameCount) return null;
  const frameTimesUs: number[] = [];
  for (const value of record.frameTimesUs) {
    const time = finiteNonNegative(value);
    if (time === null) return null;
    frameTimesUs.push(time);
  }
  if (frameTimesUs.some((time, index) => index > 0 && time < frameTimesUs[index - 1]!)) return null;
  if (!Array.isArray(record.requirements) || record.requirements.length > 64) return null;
  const requirements: SellingPointRequirementEvidence[] = [];
  const seenIds = new Set<string>();
  for (const entry of record.requirements) {
    const item = plainObject(entry);
    if (!item) return null;
    const requirementId = textField(item, ['requirementId'], 120);
    const themeId = textField(item, ['themeId'], 120);
    const requirementText = textField(item, ['requirementText'], 400);
    if (!requirementId || !themeId || !requirementText || seenIds.has(requirementId)) return null;
    seenIds.add(requirementId);
    const rawStatus = item.status;
    if (rawStatus !== 'supported' && rawStatus !== 'partial' && rawStatus !== 'uncertain' && rawStatus !== 'unsupported') return null;
    let status: SellingPointEvidenceStatus = rawStatus;
    if (typeof item.seen !== 'boolean') return null;
    let seen = item.seen;
    if (!Array.isArray(item.evidenceFrames) || item.evidenceFrames.length > 32) return null;
    let frames: number[] = [];
    let framesValid = true;
    for (const value of item.evidenceFrames) {
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > frameCount || frames.includes(value)) {
        framesValid = false;
        break;
      }
      frames.push(value);
    }
    if (!framesValid) {
      frames = [];
      if (status === 'supported' || status === 'partial') status = 'uncertain';
      seen = false;
    }
    if ((status === 'supported' || status === 'partial') && frames.length === 0) {
      status = 'uncertain';
      seen = false;
    }
    if (item.evidenceTimesUs !== undefined) {
      if (!Array.isArray(item.evidenceTimesUs) || item.evidenceTimesUs.length !== frames.length) {
        frames = [];
        if (status === 'supported' || status === 'partial') status = 'uncertain';
        seen = false;
      } else if (item.evidenceTimesUs.some(value => finiteNonNegative(value) === null)) {
        frames = [];
        if (status === 'supported' || status === 'partial') status = 'uncertain';
        seen = false;
      }
    }
    // 只认按图号从实际 frameTimesUs 推得的时间，保证同一结论可追溯到图号与时间。
    const evidenceTimesUs = frames.map(index => frameTimesUs[index - 1]!);
    const nullableText = (key: string): string | null | undefined => {
      const value = item[key];
      if (value === null || value === undefined) return null;
      return typeof value === 'string' ? value.slice(0, 400) : undefined;
    };
    const subject = nullableText('subject');
    const part = nullableText('part');
    const direction = nullableText('direction');
    const observedAction = nullableText('observedAction');
    const result = nullableText('result');
    if (subject === undefined || part === undefined || direction === undefined
      || observedAction === undefined || result === undefined) return null;
    if (item.reason !== undefined && typeof item.reason !== 'string') return null;
    const reason = typeof item.reason === 'string' ? item.reason.slice(0, 1200) : '';
    const uncertainReasons = strictStringArray(item.uncertainReasons, 32);
    if (!uncertainReasons) return null;
    requirements.push({
      requirementId, themeId, requirementText, status, seen,
      evidenceFrames: frames, evidenceTimesUs,
      subject, part, direction, observedAction, result, reason, uncertainReasons,
    });
  }
  const issues = strictStringArray(record.issues, 64);
  if (!issues) return null;
  return {
    version: MATERIAL_SELLING_POINT_EVIDENCE_VERSION,
    method: MATERIAL_SELLING_POINT_VISION_METHOD,
    bindingKey, libraryId, libraryRevision, summaryVersion, summaryFingerprint, requirementsFingerprint,
    model: {
      providerId, model: modelName, ...(executionScope ? { executionScope } : {}), configFingerprint,
    },
    frameCount, frameTimesUs, requirements, issues,
  };
}

/** 严格读取已持久化的版本化证据集合；未知版本、重复绑定或结构损坏一律返回 null（不猜语义）。 */
export function readMaterialSellingPointEvidenceSet(raw: unknown): MaterialSellingPointEvidenceSet | null {
  const record = plainObject(raw);
  if (!record || record.version !== MATERIAL_SELLING_POINT_EVIDENCE_SET_VERSION) return null;
  if (!Array.isArray(record.entries) || record.entries.length > 32) return null;
  const entries: MaterialSellingPointEvidence[] = [];
  const seenBindings = new Set<string>();
  for (const item of record.entries) {
    const entry = readStoredEvidence(item);
    if (!entry || seenBindings.has(entry.bindingKey)) return null;
    seenBindings.add(entry.bindingKey);
    entries.push(entry);
  }
  if (!entries.length) return null;
  return { version: MATERIAL_SELLING_POINT_EVIDENCE_SET_VERSION, entries };
}

function evidenceMatchesRequest(entry: MaterialSellingPointEvidence, request: SellingPointVisionRequest): boolean {
  const context = request.context;
  const identity = request.model;
  if (entry.bindingKey !== request.bindingKey) return false;
  if (entry.libraryId !== context.libraryId || entry.libraryRevision !== context.libraryRevision) return false;
  if (entry.summaryVersion !== context.summaryVersion || entry.summaryFingerprint !== context.summaryFingerprint
    || entry.requirementsFingerprint !== context.requirementsFingerprint) return false;
  if (entry.model.providerId !== identity.providerId || entry.model.model !== identity.model) return false;
  if ((entry.model.executionScope ?? '') !== (identity.executionScope ?? '')) return false;
  if (entry.model.configFingerprint !== identity.configFingerprint) return false;
  return context.requirements.every(requirement =>
    entry.requirements.some(item => item.requirementId === requirement.id && item.requirementText === requirement.text));
}

/** 精确按当前请求的库版本/摘要/需求/模型/配置找证据；不匹配的旧定向结论不会被返回。 */
export function findSellingPointEvidenceForRequest(
  set: MaterialSellingPointEvidenceSet | null | undefined,
  request: SellingPointVisionRequest,
): MaterialSellingPointEvidence | null {
  if (!set) return null;
  const found = set.entries.find(entry => entry.bindingKey === request.bindingKey);
  return found && evidenceMatchesRequest(found, request) ? found : null;
}

/** 同一原片的新库会重新分配 UUID。只按唯一且逐字相同的可见要求复核，
 * 保留原始绑定键、库版本和图号。不能用标题、近义动作或新库推断历史观察。 */
export function reuseSellingPointObservation(
  set: MaterialSellingPointEvidenceSet | null | undefined,
  context: SellingPointVisionContext,
  model?: SellingPointVisionModelIdentity,
): MaterialSellingPointEvidence | null {
  if (!set || !context.requirements.length
    || new Set(context.requirements.map(item => item.text)).size !== context.requirements.length) return null;
  for (const entry of [...set.entries].reverse()) {
    if (entry.libraryRevision >= context.libraryRevision || entry.summaryVersion !== context.summaryVersion
      || entry.frameCount < 1 || entry.frameCount !== entry.frameTimesUs.length) continue;
    if (model && (model.providerId !== entry.model.providerId || model.model !== entry.model.model
      || model.configFingerprint !== entry.model.configFingerprint
      || (model.executionScope ?? '') !== (entry.model.executionScope ?? ''))) continue;
    const mapped = context.requirements.flatMap(requirement => {
      const matches = entry.requirements.filter(old => old.requirementText === requirement.text);
      return matches.length === 1 ? [{ ...matches[0]!, requirementId: requirement.id, themeId: requirement.themeId }] : [];
    });
    if (mapped.length === context.requirements.length) return { ...entry, requirements: mapped };
  }
  return null;
}

export function hasSellingPointEvidenceForRequest(
  set: MaterialSellingPointEvidenceSet | null | undefined,
  request: SellingPointVisionRequest,
): boolean {
  return findSellingPointEvidenceForRequest(set, request) !== null
    || reuseSellingPointObservation(set, request.context, request.model) !== null;
}

/**
 * 不绑定具体模型/配置的上下文覆盖检查：给资料视图判断「当前卖点库是否已经产生过定向证据」。
 * 用于决定是否还需要把素材排入视觉分析（换模型/配置时由具体调用方按请求精确判断）。
 */
export function hasSellingPointEvidenceForContext(
  set: MaterialSellingPointEvidenceSet | null | undefined,
  context: SellingPointVisionContext,
): boolean {
  if (!set) return false;
  return set.entries.some(entry =>
    entry.libraryId === context.libraryId
    && entry.libraryRevision === context.libraryRevision
    && entry.summaryVersion === context.summaryVersion
    && entry.summaryFingerprint === context.summaryFingerprint
    && entry.requirementsFingerprint === context.requirementsFingerprint
    && context.requirements.every(requirement =>
      entry.requirements.some(item => item.requirementId === requirement.id && item.requirementText === requirement.text)))
    || reuseSellingPointObservation(set, context) !== null;
}

/** 只有 supported 且带合法图号证据的要求才可当作已证实；partial/uncertain/unsupported 都不算。 */
export function sellingPointRequirementConfirmed(
  evidence: Pick<SellingPointRequirementEvidence, 'status' | 'evidenceFrames'> | null | undefined,
): boolean {
  return Boolean(evidence && evidence.status === 'supported' && evidence.evidenceFrames.length > 0);
}
