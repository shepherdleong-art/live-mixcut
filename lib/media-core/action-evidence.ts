/**
 * 版本化动作/状态证据：一份内容观察可以有多个动作或稳定状态事实。
 *
 * 这是纯数据层：时间统一用原片微秒；旧单 `action` 保持原样，绝不当作
 * `video-action-evidence/1` 的事实。无法证明的时间结构保留为不确定原因，
 * 未知版本返回 null（fail closed），不能被猜成已验证。
 */
export const VIDEO_ACTION_EVIDENCE_VERSION = 'video-action-evidence/1' as const;

export type VideoActionFactKind = 'transition' | 'continuous' | 'state';

export interface VideoActionFact {
  /** 同一内容观察内稳定；如 a1、s1。 */
  id: string;
  kind: VideoActionFactKind;
  subject: string;
  location: string | null;
  action: string | null;
  beforeStates: string[];
  afterStates: string[];
  /** 转换开始；稳定状态和纯连续动作可为 null。 */
  startUs: number | null;
  /** 转换完成；continuous/state 为 null。 */
  doneUs: number | null;
  /** 该事实被观察覆盖的原片区间。 */
  observedFromUs: number;
  endUs: number;
  /** 真正支持方向/完成/状态的证据时间点（原片微秒）。 */
  evidenceTimesUs: number[];
  /** 非空即不确定；如遮挡、完成点越界、前后帧缺失。 */
  uncertainReasons: string[];
}

export interface VideoActionEvidence {
  version: typeof VIDEO_ACTION_EVIDENCE_VERSION;
  /** 视觉方法/提示词/schema 版本；缓存身份的一部分。 */
  method: string;
  modelIdentity?: { providerId: string; model: string };
  facts: VideoActionFact[];
}

export interface VideoActionEvidenceIssue {
  factId: string | null;
  message: string;
}

function plainObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function text(value: unknown, limit = 160): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, limit) : null;
}

function strings(value: unknown, limit = 16): string[] {
  return Array.isArray(value)
    ? [...new Set(value.map(item => text(item, 80)).filter((item): item is string => Boolean(item)))].slice(0, limit)
    : [];
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : null;
}

function nullableString(value: unknown, limit = 160): string | null {
  return text(value, limit);
}

/**
 * 读入持久化/模型给的事实列表。未知版本返回 null；单条结构损坏跳过；
 * 时间结构不合法的事实保留 id 但强制标成不确定并清空可证明字段，
 * 让上层判 uncertain 而不是误用。
 */
export function readVideoActionEvidence(raw: unknown, durationUs: number): VideoActionEvidence | null {
  const body = plainObject(raw);
  if (!body || body.version !== VIDEO_ACTION_EVIDENCE_VERSION || !Array.isArray(body.facts)) return null;
  const method = text(body.method, 120) ?? 'unknown';
  const model = plainObject(body.modelIdentity);
  const modelIdentity = model && typeof model.providerId === 'string' && typeof model.model === 'string'
    ? { providerId: model.providerId, model: model.model } : undefined;
  const facts: VideoActionFact[] = [];
  const seen = new Set<string>();
  for (const entry of body.facts.slice(0, 64)) {
    const item = plainObject(entry);
    if (!item) continue;
    const id = text(item.id, 80);
    const subject = text(item.subject, 120);
    const kind = item.kind === 'transition' || item.kind === 'continuous' || item.kind === 'state' ? item.kind : null;
    if (!id || !subject || !kind || seen.has(id)) continue;
    seen.add(id);
    const startUs = item.startUs === null || item.startUs === undefined ? null : finite(item.startUs);
    const doneUs = item.doneUs === null || item.doneUs === undefined ? null : finite(item.doneUs);
    const observedFromUs = finite(item.observedFromUs) ?? 0;
    const endUs = finite(item.endUs) ?? 0;
    const evidenceTimesUs = Array.isArray(item.evidenceTimesUs)
      ? item.evidenceTimesUs.map(finite).filter((time): time is number => time !== null).slice(0, 64) : [];
    const uncertainReasons = strings(item.uncertainReasons, 16);
    const parsed: VideoActionFact = {
      id, kind, subject,
      location: nullableString(item.location),
      action: nullableString(item.action),
      beforeStates: strings(item.beforeStates),
      afterStates: strings(item.afterStates),
      startUs, doneUs, observedFromUs, endUs, evidenceTimesUs, uncertainReasons,
    };
    const problems = factTimeProblems(parsed, durationUs);
    // 证据点缺失/类型异常也记录为不确定（不静默丢弃后当成完整）。
    if (Array.isArray(item.evidenceTimesUs) && item.evidenceTimesUs.length > evidenceTimesUs.length) {
      problems.push('证据时间点不是有效微秒数字');
    }
    if (problems.length) {
      parsed.uncertainReasons = [...new Set([...parsed.uncertainReasons, ...problems])];
    }
    facts.push(parsed);
  }
  return { version: VIDEO_ACTION_EVIDENCE_VERSION, method, ...(modelIdentity ? { modelIdentity } : {}), facts };
}

/** 显式证据的结构/时间校验；problems 为空表示可被纯规则使用。 */
export function validateVideoActionEvidence(value: VideoActionEvidence, durationUs: number): string[] {
  if (value.version !== VIDEO_ACTION_EVIDENCE_VERSION) return ['未知的动作证据版本'];
  const issues: string[] = [];
  const ids = new Set<string>();
  for (const fact of value.facts) {
    if (ids.has(fact.id)) issues.push(`事实 ${fact.id} 重复`);
    ids.add(fact.id);
    for (const problem of factTimeProblems(fact, durationUs)) issues.push(`${fact.id}：${problem}`);
  }
  return issues;
}

export function factTimeProblems(fact: VideoActionFact, durationUs: number): string[] {
  const problems: string[] = [];
  const limit = Number.isFinite(durationUs) && durationUs > 0 ? durationUs : 0;
  if (!(limit > 0)) return ['原片时长无效'];
  const within = (time: number | null): boolean => time === null || (Number.isSafeInteger(time) && time >= 0 && time <= limit);
  if (!within(fact.observedFromUs) || !within(fact.endUs) || fact.endUs <= fact.observedFromUs) {
    problems.push('观察区间非法或超出原片');
  }
  if (!within(fact.startUs) || !within(fact.doneUs)) problems.push('动作开始/完成时间超出原片');
  if (fact.startUs !== null && fact.doneUs !== null && fact.doneUs <= fact.startUs) {
    problems.push('完成时间不晚于开始时间');
  }
  if (fact.startUs !== null && fact.startUs < fact.observedFromUs) problems.push('开始时间早于观察区间');
  if (fact.startUs !== null && fact.startUs >= fact.endUs) problems.push('开始时间不在观察区间内');
  if (fact.doneUs !== null && (fact.doneUs < fact.observedFromUs || fact.doneUs >= fact.endUs)) {
    problems.push('完成时间不在观察区间内');
  }
  if (fact.endUs > 0 && fact.endUs <= fact.observedFromUs) problems.push('结束时间不晚于开始观察');
  for (let index = 0; index < fact.evidenceTimesUs.length; index += 1) {
    const time = fact.evidenceTimesUs[index];
    if (!within(time)) problems.push('证据时间点超出原片');
    if (time < fact.observedFromUs || time > fact.endUs) problems.push('证据时间点超出观察区间');
    if (index > 0 && time <= fact.evidenceTimesUs[index - 1]) problems.push('证据时间点未递增');
  }
  if (fact.kind === 'transition' && fact.uncertainReasons.length === 0) {
    if (fact.startUs === null || fact.doneUs === null) problems.push('离散动作缺少开始或完成点');
    if (!fact.evidenceTimesUs.length) problems.push('离散动作缺少可证明方向/完成的证据时间点');
  }
  if ((fact.kind === 'continuous' || fact.kind === 'state') && fact.uncertainReasons.length === 0) {
    if (fact.doneUs !== null) problems.push(`${fact.kind === 'state' ? '稳定状态' : '连续动作'}不应有离散完成点`);
    if (!fact.evidenceTimesUs.length) problems.push('缺少状态观察证据时间点');
  }
  return [...new Set(problems)];
}
