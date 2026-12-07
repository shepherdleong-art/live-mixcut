/**
 * 有效片段边界误差：逐端时间码、有方向偏差、绝对误差分布，以及
 * 「本机直出 / 转交复核 / 错误直出」的分类。
 *
 * 口径约定（写进报告第 4 节，必须与门槛同源）：
 * - 有方向偏差 = 预测端点 − 人工端点；正数表示晚（保留更多片尾/更少片头），负数表示早。
 * - 高置信度直出（direct）：本机置信度分级为 `high`，该类样本不会再送辅助 AI 复核。
 * - 转交复核（review）：本机置信度分级为 `review`，需要辅助 AI 或人工兜底。
 * - 错误直出（wrong_direct）：直出且该端绝对误差 > 容差；这是最严重的一类。
 * - 误剪正片（over_trim）：入点晚于人工入点、或出点早于人工出点，且超出容差。
 * - 保留废片（under_trim）：入点早于人工入点、或出点晚于人工出点，且超出容差。
 */

export const DEFAULT_EDGE_TOLERANCE_US = 500_000;

/** 绝对误差分布的分桶（微秒）。 */
export const ERROR_BUCKETS_US = Object.freeze([
  { id: 'lt_100ms', label: '≤0.10 秒', maxUs: 100_000 },
  { id: 'lt_250ms', label: '0.10–0.25 秒', maxUs: 250_000 },
  { id: 'lt_500ms', label: '0.25–0.50 秒', maxUs: 500_000 },
  { id: 'lt_1000ms', label: '0.50–1.00 秒', maxUs: 1_000_000 },
  { id: 'gte_1000ms', label: '>1.00 秒', maxUs: Number.POSITIVE_INFINITY },
]);

/**
 * @param {number} value
 * @returns {number}
 */
function abs(value) {
  return Math.abs(value);
}

/**
 * 分位数（最近秩法，样本很少时不插值）。
 * @param {number[]} sorted 已升序
 * @param {number} ratio 0..1
 */
function quantile(sorted, ratio) {
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0];
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil(ratio * sorted.length) - 1));
  return sorted[rank];
}

/**
 * 一组有方向误差的统计量。
 * @param {number[]} signedErrorsUs
 */
export function errorStats(signedErrorsUs) {
  const values = signedErrorsUs.filter(Number.isFinite);
  if (values.length === 0) {
    return {
      count: 0, meanSignedUs: null, maeUs: null, medianAbsUs: null, p90AbsUs: null,
      maxAbsUs: null, minSignedUs: null, maxSignedUs: null, buckets: ERROR_BUCKETS_US.map(bucket => ({ ...bucket, count: 0 })),
    };
  }
  const absSorted = values.map(abs).sort((left, right) => left - right);
  const buckets = ERROR_BUCKETS_US.map((bucket, index) => {
    const lower = index === 0 ? -1 : ERROR_BUCKETS_US[index - 1].maxUs;
    return {
      ...bucket,
      count: absSorted.filter(value => value > lower && value <= bucket.maxUs).length,
    };
  });
  return {
    count: values.length,
    meanSignedUs: Math.round(values.reduce((sum, value) => sum + value, 0) / values.length),
    maeUs: Math.round(absSorted.reduce((sum, value) => sum + value, 0) / values.length),
    medianAbsUs: Math.round(/** @type {number} */ (quantile(absSorted, 0.5))),
    p90AbsUs: Math.round(/** @type {number} */ (quantile(absSorted, 0.9))),
    maxAbsUs: Math.round(absSorted.at(-1) ?? 0),
    minSignedUs: Math.round(Math.min(...values)),
    maxSignedUs: Math.round(Math.max(...values)),
    buckets,
  };
}

/**
 * 单端分类。
 * @param {{ truthUs: number | null, predictedUs: number | null, confidence: 'high' | 'review' | null, toleranceUs?: number }} input
 */
export function classifyEdge({ truthUs, predictedUs, confidence, toleranceUs = DEFAULT_EDGE_TOLERANCE_US }) {
  const truthKnown = Number.isFinite(truthUs);
  const predictedKnown = Number.isFinite(predictedUs);
  if (!truthKnown) {
    return {
      verdict: 'undetermined', errorUs: null, overTrimUs: null, underTrimUs: null,
      reason: '人工端点未定，本实验保留在报告中单列计数，不参与误差判定',
    };
  }
  if (!predictedKnown) {
    return { verdict: 'undetermined', errorUs: null, overTrimUs: null, underTrimUs: null, reason: '本机未给出该端点' };
  }
  const errorUs = /** @type {number} */ (predictedUs) - /** @type {number} */ (truthUs);
  const overTrimUs = Math.max(0, errorUs);
  const underTrimUs = Math.max(0, -errorUs);
  const withinTolerance = abs(errorUs) <= toleranceUs;
  if (confidence === 'review') {
    return {
      verdict: 'review_required', errorUs, overTrimUs, underTrimUs,
      reason: `本机判为疑难镜头（需复核），该端误差 ${formatSeconds(errorUs)}`,
    };
  }
  return withinTolerance
    ? { verdict: 'correct_direct', errorUs, overTrimUs, underTrimUs, reason: `高置信度直出，误差 ${formatSeconds(errorUs)} 在容差内` }
    : {
        verdict: 'wrong_direct', errorUs, overTrimUs, underTrimUs,
        reason: `高置信度直出但误差 ${formatSeconds(errorUs)} 超出容差 ${formatSeconds(toleranceUs)}`,
      };
}

/**
 * 整条样本的两端对比。
 * @param {{
 *   sampleId: string,
 *   truth: { inUs: number | null, outUs: number | null },
 *   predicted: { inUs: number | null, outUs: number | null },
 *   confidence: 'high' | 'review' | null,
 *   toleranceUs?: number,
 * }} input
 */
export function compareBoundary({ sampleId, truth, predicted, confidence, toleranceUs = DEFAULT_EDGE_TOLERANCE_US }) {
  const inEdge = classifyEdge({ truthUs: truth?.inUs ?? null, predictedUs: predicted?.inUs ?? null, confidence, toleranceUs });
  const outEdge = classifyEdge({ truthUs: truth?.outUs ?? null, predictedUs: predicted?.outUs ?? null, confidence, toleranceUs });
  const undetermined = inEdge.verdict === 'undetermined' || outEdge.verdict === 'undetermined';
  return {
    sampleId,
    confidence,
    toleranceUs,
    inEdge,
    outEdge,
    /** 整条样本的结论：任一端未定则单列，不混进误差分布。 */
    status: undetermined ? 'undetermined' : 'measured',
    worstAbsErrorUs: Math.max(inEdge.errorUs == null ? 0 : abs(inEdge.errorUs), outEdge.errorUs == null ? 0 : abs(outEdge.errorUs)),
  };
}

/** 汇总一批样本：误差分布 + 直出/复核/错误直出计数。 */
export function aggregateBoundary(comparisons) {
  const measured = comparisons.filter(item => item.status === 'measured');
  const inErrors = measured.map(item => item.inEdge.errorUs).filter(value => value != null);
  const outErrors = measured.map(item => item.outEdge.errorUs).filter(value => value != null);
  const count = (verdict) => measured.filter(item => item.inEdge.verdict === verdict || item.outEdge.verdict === verdict).length;
  return {
    sampleCount: comparisons.length,
    measuredCount: measured.length,
    undeterminedCount: comparisons.length - measured.length,
    inError: errorStats(/** @type {number[]} */ (inErrors)),
    outError: errorStats(/** @type {number[]} */ (outErrors)),
    correctDirectCount: measured.filter(item => item.inEdge.verdict === 'correct_direct' && item.outEdge.verdict === 'correct_direct').length,
    reviewRequiredCount: count('review_required'),
    wrongDirectCount: count('wrong_direct'),
    overTrimCount: measured.filter(item => item.inEdge.verdict === 'wrong_direct' || item.outEdge.verdict === 'wrong_direct').length,
  };
}

/** 微秒 → 带符号秒，固定 3 位，用于报告逐条核对。 */
export function formatSeconds(us) {
  if (!Number.isFinite(us)) return '—';
  const seconds = us / 1_000_000;
  return `${seconds >= 0 ? '+' : ''}${seconds.toFixed(3)}s`;
}

/** 微秒 → `m:ss.mmm` 时间码。 */
export function formatTimecode(us) {
  if (!Number.isFinite(us)) return '—';
  const sign = us < 0 ? '-' : '';
  const total = Math.abs(us);
  const minutes = Math.floor(total / 60_000_000);
  const seconds = Math.floor((total % 60_000_000) / 1_000_000);
  const millis = Math.round((total % 1_000_000) / 1_000);
  return `${sign}${minutes}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}
