/**
 * 数值门槛判定。
 *
 * 关键纪律：**门槛在跑模型前冻结**。`annotations/thresholds.json` 里每项门槛同时有
 *   - `preset`：提案值（我在看模型输出前写下的默认值）；
 *   - `value` ：剪辑师确认后填入的冻结值；
 *   - `status`：`pending` | `frozen`。
 * 只有 `status === 'frozen'` 且 `value` 是合法数值时，该项才可能给出「通过 / 未通过」。
 * 未冻结一律判「待定」，并在报告里同时给出「按预设值的参考判定」——
 * 参考判定只用于让人看懂数值，不构成上线依据。
 */

export const VERDICT = Object.freeze({
  PASS: '通过',
  FAIL: '未通过',
  INSUFFICIENT: '证据不足',
  PENDING: '待定',
});

const COMPARATORS = Object.freeze({
  lte: (actual, value) => actual <= value,
  lt: (actual, value) => actual < value,
  gte: (actual, value) => actual >= value,
  gt: (actual, value) => actual > value,
});

export const COMPARATOR_LABEL = Object.freeze({
  lte: '≤', lt: '<', gte: '≥', gt: '>',
});

/**
 * @typedef {{
 *   id: string,
 *   label: string,
 *   metric: string,
 *   comparator: 'lte' | 'lt' | 'gte' | 'gt',
 *   unit: string,
 *   preset: number | null,
 *   value: number | null,
 *   status: 'pending' | 'frozen',
 *   requiresOnlineComparison: boolean,
 *   requiresAiBaseline: boolean,
 *   note: string,
 * }} ThresholdItem
 */

/**
 * 单项判定的机械规则（顺序即优先级）：
 * 1. 门槛未冻结 → 待定
 * 2. 该门槛要求在线对照而在线缺测 → 证据不足
 * 3. 该门槛要求现行 AI 边界基线而基线缺测 → 证据不足
 * 4. 实测值缺失 → 证据不足
 * 5. 比较通过 → 通过；否则未通过
 * @param {ThresholdItem} item
 * @param {number | null | undefined} actual
 * @param {{ onlineAvailable?: boolean, aiBaselineAvailable?: boolean }} [context]
 */
export function evaluateThreshold(item, actual, context = {}) {
  const onlineAvailable = context.onlineAvailable ?? true;
  const aiBaselineAvailable = context.aiBaselineAvailable ?? true;
  const preset = Number.isFinite(item.preset) ? /** @type {number} */ (item.preset) : null;
  const referenceVerdict = preset == null || !Number.isFinite(actual)
    ? VERDICT.INSUFFICIENT
    : COMPARATORS[item.comparator](/** @type {number} */ (actual), preset) ? VERDICT.PASS : VERDICT.FAIL;
  const base = {
    id: item.id,
    label: item.label,
    metric: item.metric,
    comparator: item.comparator,
    comparatorLabel: COMPARATOR_LABEL[item.comparator],
    unit: item.unit,
    actual: Number.isFinite(actual) ? /** @type {number} */ (actual) : null,
    preset,
    frozenValue: Number.isFinite(item.value) ? item.value : null,
    requiresOnlineComparison: Boolean(item.requiresOnlineComparison),
    requiresAiBaseline: Boolean(item.requiresAiBaseline),
    referenceVerdict,
  };
  if (item.status !== 'frozen') {
    return { ...base, verdict: VERDICT.PENDING, reason: '门槛尚未由剪辑师冻结（status=pending），不得据此判定上线通过' };
  }
  if (item.requiresOnlineComparison && !onlineAvailable) {
    return { ...base, verdict: VERDICT.INSUFFICIENT, reason: '在线识别缺测，该相对门槛无法判定' };
  }
  if (item.requiresAiBaseline && !aiBaselineAvailable) {
    return { ...base, verdict: VERDICT.INSUFFICIENT, reason: '现行辅助 AI 边界基线缺测，该相对门槛无法判定' };
  }
  if (!Number.isFinite(actual)) {
    return { ...base, verdict: VERDICT.INSUFFICIENT, reason: '该项实测值缺失（缺测），无法判定' };
  }
  const passed = COMPARATORS[item.comparator](/** @type {number} */ (actual), /** @type {number} */ (item.value));
  return {
    ...base,
    verdict: passed ? VERDICT.PASS : VERDICT.FAIL,
    reason: passed
      ? `实测 ${formatMetric(actual, item.unit)} ${COMPARATOR_LABEL[item.comparator]} 冻结门槛 ${formatMetric(/** @type {number} */ (item.value), item.unit)}`
      : `实测 ${formatMetric(actual, item.unit)} 违反冻结门槛 ${COMPARATOR_LABEL[item.comparator]} ${formatMetric(/** @type {number} */ (item.value), item.unit)}`,
  };
}

/**
 * @param {{ items: ThresholdItem[] }} doc
 * @param {Record<string, number | null | undefined>} actuals
 * @param {{ onlineAvailable?: boolean, aiBaselineAvailable?: boolean }} [context]
 */
export function evaluateAll(doc, actuals, context = {}) {
  const results = (doc.items ?? []).map(item => evaluateThreshold(item, actuals[item.metric], context));
  return { results, ...summarize(results) };
}

/** 汇总判定：结论完全由逐项判定机械推出，不由人写死。 */
export function summarize(results) {
  const count = verdict => results.filter(item => item.verdict === verdict).length;
  const failed = results.filter(item => item.verdict === VERDICT.FAIL);
  const pending = results.filter(item => item.verdict === VERDICT.PENDING);
  const insufficient = results.filter(item => item.verdict === VERDICT.INSUFFICIENT);
  const passing = results.filter(item => item.verdict === VERDICT.PASS);
  let status;
  if (failed.length > 0) status = 'not_passed';
  else if (pending.length > 0) status = 'pending_threshold_freeze';
  else if (insufficient.length > 0) status = 'insufficient_evidence';
  else status = 'all_absolute_thresholds_passed';
  return {
    counts: {
      [VERDICT.PASS]: count(VERDICT.PASS),
      [VERDICT.FAIL]: failed.length,
      [VERDICT.INSUFFICIENT]: insufficient.length,
      [VERDICT.PENDING]: pending.length,
    },
    passing,
    failed,
    pending,
    insufficient,
    status,
    /** 是否满足「解锁工单 07」的机械条件（仍需用户明确签字）。 */
    unlock07: status === 'all_absolute_thresholds_passed',
    blockedReasons: [
      ...failed.map(item => `未通过：${item.label}（${item.reason}）`),
      ...pending.map(item => `待定：${item.label}`),
      ...insufficient.map(item => `证据不足：${item.label}（${item.reason}）`),
    ],
  };
}

export function formatMetric(value, unit) {
  if (!Number.isFinite(value)) return '—';
  switch (unit) {
    case 'ratio': return `${(value * 100).toFixed(2)}%`;
    case 'ms': return `${Math.round(value)} ms`;
    case 's': return `${value.toFixed(3)} s`;
    case 'us': return `${(value / 1000).toFixed(1)} ms`;
    case 'MiB': return `${value.toFixed(1)} MiB`;
    case 'count': return `${value}`;
    default: return `${value}`;
  }
}
