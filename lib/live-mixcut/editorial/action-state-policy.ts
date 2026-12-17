/**
 * 02 工单：统一候选资格与最终实际取段复验（纯计算）。
 *
 * 逐句配镜、定声音替代、补镜、收尾和 validate 共用这一份：
 * - LineNeed 是整句独立需求，不由候选的 action/subject 改写；
 * - judgeEvidence 三态：eligible / rejected / uncertain，不确定单列不参与自动选择；
 * - TakePolicy 记录允许窗、必须覆盖的证据区间与禁入的反向/破坏状态区间；
 * - verifyActualClip 对最终实际 clip 区间复验，不把建议值当证明。
 *
 * 纯函数：不读库、不调模型、不碰文件。
 */
import {
  factTimeProblems, type VideoActionFact,
} from '../../media-core/action-evidence.ts';

export const EDITORIAL_RULES_VERSION = 'action-state-evidence/1' as const;
export type EditorialRulesVersion = typeof EDITORIAL_RULES_VERSION;

export function isEditorialRulesVersion(value: unknown): value is EditorialRulesVersion {
  return value === EDITORIAL_RULES_VERSION;
}

export type LineNeedKind = 'transition' | 'state' | 'continuous' | 'display' | 'discourse';

export interface LineNeed {
  /** transition=明确离散动作；state=稳定状态；continuous=连续展示；display=普通展示；discourse=否定/疑问/引导等。 */
  kind: LineNeedKind;
  /** 是否真的要求画面证明（discourse/普通展示可为 false）。 */
  explicit: boolean;
  subject: string | null;
  detail: string | null;
  action: string | null;
  location: string | null;
  beforeStates: string[];
  afterStates: string[];
  quote?: string | null;
}

const NEED_KINDS = new Set<LineNeedKind>(['transition', 'state', 'continuous', 'display', 'discourse']);

function plainObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function cleanText(value: unknown, limit = 120): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, limit) : null;
}

function cleanStrings(value: unknown, limit = 12): string[] {
  return Array.isArray(value)
    ? [...new Set(value.map(item => cleanText(item, 60)).filter((item): item is string => Boolean(item)))].slice(0, limit)
    : [];
}

/** 严格读取模型/冻结的结构化 need；旧自由文本候选字段不构成需求。 */
export function readLineNeed(raw: unknown): LineNeed | null {
  const body = plainObject(raw);
  if (!body) return null;
  const kind = body.kind as LineNeedKind;
  if (!NEED_KINDS.has(kind) || typeof body.explicit !== 'boolean') return null;
  if ((kind === 'transition' || kind === 'state' || kind === 'continuous') && body.explicit !== false
    && !(cleanText(body.action) || cleanStrings(body.afterStates).length)) {
    // 明确动作/状态需求缺少可核验的诉求核心，视为结构化需求不完整。
    // 但“床头还能放绘本”后半是引导，模型应给 discourse/display；这里不猜。
    return null;
  }
  return {
    kind, explicit: body.explicit,
    subject: cleanText(body.subject), detail: cleanText(body.detail), action: cleanText(body.action),
    location: cleanText(body.location),
    beforeStates: cleanStrings(body.beforeStates), afterStates: cleanStrings(body.afterStates),
    ...(cleanText(body.quote) ? { quote: cleanText(body.quote) } : {}),
  };
}

/** 旧固定公式稿没有模型抽需求时的保守兜底：疑问/否定/引导/普通陈述不强行要求动作。 */
export function inferLineNeed(text: string): LineNeed {
  const quote = text.trim();
  const discourse = /[？?]$|吗[。！!]?$|不用|不必|别|不要|还能|可以放|赶紧|试试|下单|点链接|收到货|放心冲/.test(quote);
  const kind: LineNeedKind = discourse ? 'discourse' : 'display';
  return { kind, explicit: false, subject: null, detail: null, action: null, location: null, beforeStates: [], afterStates: [], quote };
}

export type EvidenceReasonCode =
  | 'eligible' | 'no_fact' | 'uncertain_evidence' | 'missing_evidence'
  | 'direction_conflict' | 'state_conflict' | 'location_conflict' | 'subject_conflict'
  | 'not_discrete' | 'window_insufficient';

export interface EvidenceJudgment {
  decision: 'eligible' | 'rejected' | 'uncertain';
  reason: string | null;
  reasonCode: EvidenceReasonCode;
  matchedFactIds: string[];
}

export interface EvidenceWindow { inUs: number; outUs: number; }

export interface TakePolicy {
  version: 'take-policy/1';
  candidateId: string;
  bindingId: string;
  factIds: string[];
  needKind: LineNeedKind;
  /** 主镜必须覆盖的证据区间（完成锚点与方向/状态证据）。 */
  requiredEvidenceUs: EvidenceWindow[];
  /** 允许取用的连续安全窗（已与可用/有效片段求交）。 */
  allowedWindowsUs: EvidenceWindow[];
  /** 反方向/已破坏状态事实所在的禁入区间。 */
  forbiddenUs: EvidenceWindow[];
}

export interface ClipViolation {
  code: 'invalid_range' | 'outside_allowed_window' | 'forbidden_region' | 'missing_required_evidence' | 'policy_shape';
  message: string;
  rangeUs?: EvidenceWindow;
}

export interface ActualClipVerification {
  ok: boolean;
  violations: ClipViolation[];
}

const norm = (value: string | null | undefined): string => (value ?? '').trim().toLowerCase();
const overlapText = (left: string, right: string): boolean => {
  const a = norm(left), b = norm(right);
  return Boolean(a && b && (a.includes(b) || b.includes(a)));
};
function overlapList(left: string[], right: string[]): boolean {
  return left.some(item => right.some(other => overlapText(item, other)));
}

function factTimeUsable(fact: VideoActionFact): boolean {
  return fact.uncertainReasons.length === 0 && factTimeProblems(fact, Number.MAX_SAFE_INTEGER).length === 0;
}

function factInterval(fact: VideoActionFact): EvidenceWindow {
  return { inUs: fact.observedFromUs, outUs: fact.endUs };
}

function minUs(values: Array<number | null | undefined>, fallback: number): number {
  const numbers = values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  return numbers.length ? Math.min(...numbers) : fallback;
}
function maxUs(values: Array<number | null | undefined>, fallback: number): number {
  const numbers = values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  return numbers.length ? Math.max(...numbers) : fallback;
}

function subjectConflict(need: LineNeed, fact: VideoActionFact): boolean {
  return Boolean(need.subject && !overlapText(need.subject, fact.subject)
    && !(need.detail && overlapText(need.detail, fact.subject)));
}
function locationConflict(need: LineNeed, fact: VideoActionFact): boolean {
  return Boolean(need.location && fact.location && !overlapText(need.location, fact.location));
}
/** match / conflict / unknown：前后状态直接反向算冲突；无法对齐的语义按未知（不能证明）。 */
function stateRelation(need: LineNeed, fact: VideoActionFact): 'match' | 'conflict' | 'unknown' {
  const checks: Array<{ wanted: string[]; same: string[]; opposite: string[] }> = [
    { wanted: need.afterStates, same: fact.afterStates, opposite: fact.beforeStates },
    { wanted: need.beforeStates, same: fact.beforeStates, opposite: fact.afterStates },
  ];
  let unknown = false;
  for (const check of checks) {
    if (!check.wanted.length) continue;
    if (!check.same.length && !check.opposite.length) { unknown = true; continue; }
    if (overlapList(check.wanted, check.same)) continue;
    if (overlapList(check.wanted, check.opposite) && !check.same.length) return 'conflict';
    if (overlapList(check.wanted, check.opposite)) return 'conflict';
    unknown = true;
  }
  return unknown ? 'unknown' : 'match';
}
function actionRelation(need: LineNeed, fact: VideoActionFact): 'match' | 'conflict' | 'missing' {
  if (!need.action) return fact.action || fact.kind === 'transition' || fact.kind === 'continuous' ? 'match' : 'match';
  if (!fact.action) return 'missing';
  return overlapText(need.action, fact.action) ? 'match' : 'conflict';
}

function reason(decision: EvidenceJudgment['decision'], reasonCode: EvidenceReasonCode, text: string | null,
  matchedFactIds: string[] = []): EvidenceJudgment {
  return { decision, reason: text, reasonCode, matchedFactIds };
}

/**
 * 统一三态判定。facts 可以是单个候选事实或候选的事实列表；window 为当前可用/冻结有效片段。
 */
export function judgeEvidence(need: LineNeed, facts: VideoActionFact | readonly VideoActionFact[] | null | undefined,
  window?: EvidenceWindow | null): EvidenceJudgment {
  const list = Array.isArray(facts) ? [...facts] : facts ? [facts as VideoActionFact] : [];
  // 非实指/无证明义务：不强求动作，不吃候选的 action/subject；但若显式给普通展示定位/对象，
  // 仍只拦明确矛盾，不猜同义。
  if (!need.explicit || need.kind === 'discourse') return reason('eligible', 'eligible', null, []);
  if (need.kind === 'display') {
    // 普通展示：语义由模型排序淘汰，程序只查结构化直接冲突（如有）。
    for (const fact of list) {
      if (subjectConflict(need, fact)) return reason('rejected', 'subject_conflict', '这段画面不是本句要展示的主体');
      if (locationConflict(need, fact)) return reason('rejected', 'location_conflict', '这段画面的位置与本句要求冲突');
    }
    return reason('eligible', 'eligible', null, []);
  }
  if (!list.length) return reason('uncertain', 'no_fact', '本句需要明确画面证据，但这段素材没有动作/状态事实');
  let firstRejected: EvidenceJudgment | null = null;
  let firstUncertain: EvidenceJudgment | null = null;
  const eligible: EvidenceJudgment[] = [];
  for (const fact of list) {
    const withWindow = (matched: string): EvidenceJudgment => {
      if (window) {
        const built = policyWindows(fact, need, [fact], window);
        if (!built || !built.requiredEvidenceUs.every(req => req.inUs >= window.inUs && req.outUs <= window.outUs
          && req.inUs >= built.allowedWindowsUs[0]?.inUs! && req.outUs <= built.allowedWindowsUs[0]?.outUs!)
          || !built.allowedWindowsUs.length) {
          return reason('rejected', 'window_insufficient', '动作/状态证据不在当前有效片段内', [matched]);
        }
      }
      return reason('eligible', 'eligible', null, [matched]);
    };
    if (subjectConflict(need, fact)) {
      firstRejected ??= reason('rejected', 'subject_conflict', '这段画面不是本句要的主体');
      continue;
    }
    if (locationConflict(need, fact)) {
      firstRejected ??= reason('rejected', 'location_conflict', `动作/状态位置与要求相反（画面位置：${fact.location}）`);
      continue;
    }
    const reasons = fact.uncertainReasons;
    if (reasons.length) {
      firstUncertain ??= reason('uncertain', 'uncertain_evidence', `证据不确定：${reasons.join('、')}`);
      continue;
    }
    if (need.kind === 'transition') {
      if (fact.kind !== 'transition') {
        firstUncertain ??= reason('uncertain', 'not_discrete', '这段素材只有连续展示/状态，不能证明明确离散动作完成');
        continue;
      }
      const relation = actionRelation(need, fact);
      if (relation === 'conflict') {
        firstRejected ??= reason('rejected', 'direction_conflict', `动作方向相反：本句要求「${need.action}」，画面事实是「${fact.action}」`);
        continue;
      }
      if (fact.startUs === null || fact.doneUs === null || fact.doneUs <= fact.startUs) {
        firstUncertain ??= reason('uncertain', 'missing_evidence', '动作缺少开始与完成点');
        continue;
      }
      if (!fact.evidenceTimesUs.length) {
        firstUncertain ??= reason('uncertain', 'missing_evidence', '动作缺少可证明方向/完成的证据时间点');
        continue;
      }
      if (relation !== 'match') {
        firstUncertain ??= reason('uncertain', 'missing_evidence', '动作名称无法与证据对齐');
        continue;
      }
      const states = stateRelation(need, fact);
      if (states === 'conflict') {
        firstRejected ??= reason('rejected', 'state_conflict', '前后状态与本句要求相反');
        continue;
      }
      if (states === 'unknown') {
        firstUncertain ??= reason('uncertain', 'state_conflict', '前后状态无法证明与本句一致');
        continue;
      }
      const judgment = withWindow(fact.id);
      if (judgment.decision === 'eligible') eligible.push(judgment); else firstRejected ??= judgment;
      continue;
    }
    if (need.kind === 'state') {
      if (fact.kind === 'transition') {
        if (fact.doneUs === null || fact.startUs === null || !fact.evidenceTimesUs.length) {
          firstUncertain ??= reason('uncertain', 'missing_evidence', '转换缺少完成证据，不能承担稳定状态');
          continue;
        }
        const action = actionRelation(need, fact);
        if (action === 'conflict') {
          firstRejected ??= reason('rejected', 'direction_conflict', `动作方向相反：画面记录的是「${fact.action}」`);
          continue;
        }
        const states = stateRelation(need, fact);
        if (states === 'conflict') {
          firstRejected ??= reason('rejected', 'state_conflict', '完成后的状态与本句要求相反');
          continue;
        }
        if (states === 'unknown' || (need.afterStates.length && !overlapList(need.afterStates, fact.afterStates))) {
          firstUncertain ??= reason('uncertain', 'state_conflict', '完成后的状态无法证明与本句一致');
          continue;
        }
        const judgment = withWindow(fact.id);
        if (judgment.decision === 'eligible') eligible.push(judgment); else firstRejected ??= judgment;
        continue;
      }
      if (fact.kind === 'state') {
        const states = stateRelation(need, fact);
        if (states === 'conflict') {
          firstRejected ??= reason('rejected', 'state_conflict', '稳定状态与本句要求相反');
          continue;
        }
        if (states === 'unknown') {
          firstUncertain ??= reason('uncertain', 'state_conflict', '稳定状态无法证明与本句一致');
          continue;
        }
        if (!fact.evidenceTimesUs.length) {
          firstUncertain ??= reason('uncertain', 'missing_evidence', '稳定状态没有观察证据时间点');
          continue;
        }
        const judgment = withWindow(fact.id);
        if (judgment.decision === 'eligible') eligible.push(judgment); else firstRejected ??= judgment;
        continue;
      }
      // continuous 不能承担需要保持的稳定状态（可能在移动/过渡）。
      firstUncertain ??= reason('uncertain', 'not_discrete', '连续动作不能证明已进入并保持该状态');
      continue;
    }
    // continuous 持续展示
    if (fact.kind === 'continuous' || fact.kind === 'state') {
      const action = actionRelation(need, fact);
      if (action === 'conflict') {
        firstRejected ??= reason('rejected', 'direction_conflict', `持续动作与要求相反（画面是「${fact.action}」）`);
        continue;
      }
      const states = stateRelation(need, fact);
      if (states === 'conflict') {
        firstRejected ??= reason('rejected', 'state_conflict', '持续状态与本句要求相反');
        continue;
      }
      if (states === 'unknown') {
        firstUncertain ??= reason('uncertain', 'state_conflict', '持续状态无法证明与本句一致');
        continue;
      }
      if (!fact.evidenceTimesUs.length) {
        firstUncertain ??= reason('uncertain', 'missing_evidence', '持续展示缺少观察证据时间点');
        continue;
      }
      const judgment = withWindow(fact.id);
      if (judgment.decision === 'eligible') eligible.push(judgment); else firstRejected ??= judgment;
      continue;
    }
    firstUncertain ??= reason('uncertain', 'not_discrete', '离散转换不能单独证明持续展示');
  }
  if (eligible.length) {
    const matched = eligible.flatMap(item => item.matchedFactIds);
    return reason('eligible', 'eligible', null, matched);
  }
  return firstRejected ?? firstUncertain
    ?? reason('uncertain', 'missing_evidence', '没有能证明本句的事实');
}

function intersectWindow(left: EvidenceWindow, right: EvidenceWindow): EvidenceWindow | null {
  const inUs = Math.max(left.inUs, right.inUs);
  const outUs = Math.min(left.outUs, right.outUs);
  return outUs > inUs ? { inUs, outUs } : null;
}

/** 由已匹配事实与全部同素材事实（用于禁入反向区域）推导安全窗与必须覆盖的证据。 */
function policyWindows(matched: VideoActionFact, need: LineNeed, allFacts: readonly VideoActionFact[],
  usable: EvidenceWindow): TakePolicy | null {
  if (!need.explicit || need.kind === 'discourse' || need.kind === 'display') {
    return {
      version: 'take-policy/1', candidateId: '', bindingId: '', factIds: [], needKind: need.kind,
      requiredEvidenceUs: [], allowedWindowsUs: [usable], forbiddenUs: [],
    };
  }
  let safe: EvidenceWindow;
  let required: EvidenceWindow;
  const evidence = matched.evidenceTimesUs;
  if (need.kind === 'transition') {
    const done = matched.doneUs!;
    safe = { inUs: matched.observedFromUs, outUs: matched.endUs };
    required = {
      inUs: minUs([matched.startUs, done, ...evidence], matched.observedFromUs),
      outUs: maxUs([done, ...evidence], done),
    };
  } else if (need.kind === 'state' && matched.kind === 'transition') {
    const done = matched.doneUs!;
    const after = evidence.filter(time => time >= done);
    safe = { inUs: done, outUs: matched.endUs };
    required = { inUs: done, outUs: maxUs([done, ...after], done) };
  } else {
    // state / continuous 自身稳定窗
    const support = evidence.filter(time => time >= matched.observedFromUs && time <= matched.endUs);
    safe = { inUs: matched.observedFromUs, outUs: matched.endUs };
    required = {
      inUs: minUs([...support], safe.inUs),
      outUs: maxUs([...support], safe.inUs),
    };
  }
  const allowed = intersectWindow(safe, usable);
  if (!allowed || required.inUs < allowed.inUs || required.outUs > allowed.outUs) return null;
  const forbidden: EvidenceWindow[] = [];
  for (const fact of allFacts) {
    if (fact.id === matched.id) continue;
    const action = actionRelation(need, fact);
    const states = stateRelation(need, fact);
    const conflict = action === 'conflict' || locationConflict(need, fact) || states === 'conflict';
    if (!conflict) continue;
    const window = intersectWindow(factInterval(fact), usable);
    if (window) forbidden.push(window);
  }
  return {
    version: 'take-policy/1', candidateId: '', bindingId: '', factIds: [matched.id], needKind: need.kind,
    requiredEvidenceUs: [required], allowedWindowsUs: [allowed], forbiddenUs: mergeWindows(forbidden),
  };
}

export function buildTakePolicy(input: {
  candidateId: string; bindingId: string; fact: VideoActionFact | null;
  facts?: readonly VideoActionFact[]; need: LineNeed;
  usableInUs: number; usableOutUs: number;
}): TakePolicy | null {
  const usable: EvidenceWindow = { inUs: Math.round(input.usableInUs), outUs: Math.round(input.usableOutUs) };
  if (!(usable.outUs > usable.inUs)) return null;
  const candidateFacts = input.fact ? [input.fact] : [];
  const judgment = judgeEvidence(input.need, candidateFacts, usable);
  if (judgment.decision !== 'eligible') return null;
  const matched = input.fact && (judgment.matchedFactIds.includes(input.fact.id) || !input.need.explicit
    || input.need.kind === 'discourse' || input.need.kind === 'display') ? input.fact : null;
  if (matched) {
    const all = [...new Map([...(input.facts ?? []), ...candidateFacts].map(item => [item.id, item])).values()];
    const built = policyWindows(matched, input.need, all, usable);
    if (!built) return null;
    return { ...built, candidateId: input.candidateId, bindingId: input.bindingId,
      factIds: [matched.id], };
  }
  return {
    version: 'take-policy/1', candidateId: input.candidateId, bindingId: input.bindingId, factIds: [],
    needKind: input.need.kind, requiredEvidenceUs: [], allowedWindowsUs: [usable], forbiddenUs: [],
  };
}

export function mergeWindows(windows: readonly EvidenceWindow[]): EvidenceWindow[] {
  const sorted = windows.map(item => ({ inUs: Math.round(item.inUs), outUs: Math.round(item.outUs) }))
    .filter(item => item.outUs > item.inUs).sort((left, right) => left.inUs - right.inUs);
  const merged: EvidenceWindow[] = [];
  for (const item of sorted) {
    const last = merged.at(-1);
    if (last && item.inUs <= last.outUs) last.outUs = Math.max(last.outUs, item.outUs);
    else merged.push({ ...item });
  }
  return merged;
}

function intersects(left: EvidenceWindow, right: EvidenceWindow): boolean {
  return left.inUs < right.outUs && left.outUs > right.inUs;
}

/** 对最终实际区间复验：主镜还要覆盖 required，补镜/尾延只要求安全且不碰 forbidden。 */
export function verifyActualClip(policy: TakePolicy, actualRangeUs: EvidenceWindow,
  role: 'primary' | 'continuation'): ActualClipVerification {
  const violations: ClipViolation[] = [];
  const actual = {
    inUs: Math.round(actualRangeUs.inUs), outUs: Math.round(actualRangeUs.outUs),
  };
  if (!(actual.outUs > actual.inUs) || !Number.isSafeInteger(actual.inUs) || !Number.isSafeInteger(actual.outUs)) {
    return { ok: false, violations: [{ code: 'invalid_range', message: '实际取段区间为空、倒序或不是有效微秒整数', rangeUs: actual }] };
  }
  if (!policy || policy.version !== 'take-policy/1' || !Array.isArray(policy.allowedWindowsUs)
    || !Array.isArray(policy.requiredEvidenceUs) || !Array.isArray(policy.forbiddenUs)) {
    return { ok: false, violations: [{ code: 'policy_shape', message: '缺少有效的取段证明策略（不能推定已验证）', rangeUs: actual }] };
  }
  const allowed = mergeWindows(policy.allowedWindowsUs);
  const insideOne = allowed.some(window => actual.inUs >= window.inUs && actual.outUs <= window.outUs);
  if (!insideOne) {
    violations.push({ code: 'outside_allowed_window',
      message: `实际取段 ${(actual.inUs / 1e6).toFixed(2)}–${(actual.outUs / 1e6).toFixed(2)}s 越出安全窗，可能带入反向动作或未证实画面`,
      rangeUs: actual });
  }
  for (const forbidden of policy.forbiddenUs) {
    if (intersects(actual, forbidden)) {
      violations.push({ code: 'forbidden_region',
        message: `实际取段与反向/已破坏状态区间相交（${(forbidden.inUs / 1e6).toFixed(2)}–${(forbidden.outUs / 1e6).toFixed(2)}s）`,
        rangeUs: forbidden });
    }
  }
  if (role === 'primary' && !violations.some(item => item.code === 'outside_allowed_window')) {
    for (const required of policy.requiredEvidenceUs) {
      if (actual.inUs > required.inUs || actual.outUs < required.outUs) {
        violations.push({ code: 'missing_required_evidence',
          message: `主镜没有覆盖本句所需的动作/状态证据（需 ${(required.inUs / 1e6).toFixed(2)}–${(required.outUs / 1e6).toFixed(2)}s）`,
          rangeUs: required });
      }
    }
  }
  // 主镜即使被 allowed 裁掉，也仍要明确报出未覆盖证据（上面只在 insideOne 时查，这里补漏，
  // 避免一个越窗错误掩盖“动作没演完”的独立原因）。
  if (role === 'primary') {
    for (const required of policy.requiredEvidenceUs) {
      if ((actual.inUs > required.inUs || actual.outUs < required.outUs)
        && !violations.some(item => item.code === 'missing_required_evidence' && item.rangeUs?.inUs === required.inUs
          && item.rangeUs?.outUs === required.outUs)) {
        violations.push({ code: 'missing_required_evidence',
          message: `主镜没有覆盖本句所需的动作/状态证据（需 ${(required.inUs / 1e6).toFixed(2)}–${(required.outUs / 1e6).toFixed(2)}s）`,
          rangeUs: required });
      }
    }
  }
  return { ok: violations.length === 0, violations };
}
