/**
 * 字错率（CER）与编辑操作对齐。
 *
 * 口径：字错率 =（插入数 + 删除数 + 替换数）÷ 参考字数。
 * 参考字数与识别结果都按 `normalize.mjs` 的 token 口径计数，
 * 因此标点、空白、全半角差异不会制造差错，而专词与数字的差异会如实反映在替换里。
 */
import { tokenize } from './normalize.mjs';

/**
 * @typedef {'equal' | 'substitution' | 'insertion' | 'deletion'} EditType
 * @typedef {{ type: EditType, refToken: string | null, hypToken: string | null, refIndex: number | null, hypIndex: number | null }} EditOp
 */

/**
 * 最小编辑距离对齐。代价：等 0、替换 1、插入 1、删除 1。
 * 回溯时优先「替换」，避免把一次替换拆成「删除 + 插入」两笔。
 * @param {readonly string[]} reference
 * @param {readonly string[]} hypothesis
 * @returns {{ ops: EditOp[], substitutions: number, insertions: number, deletions: number, distance: number }}
 */
export function alignTokens(reference, hypothesis) {
  const n = reference.length;
  const m = hypothesis.length;
  if (n === 0 && m === 0) return { ops: [], substitutions: 0, insertions: 0, deletions: 0, distance: 0 };

  // dp[i][j]：reference 前 i 个 token 对齐到 hypothesis 前 j 个 token 的最小代价。
  const width = m + 1;
  const dp = new Uint32Array((n + 1) * width);
  for (let i = 1; i <= n; i += 1) dp[i * width] = i;
  for (let j = 1; j <= m; j += 1) dp[j] = j;
  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      const same = reference[i - 1] === hypothesis[j - 1];
      const substitute = dp[(i - 1) * width + (j - 1)] + (same ? 0 : 1);
      const remove = dp[(i - 1) * width + j] + 1;
      const insert = dp[i * width + (j - 1)] + 1;
      dp[i * width + j] = Math.min(substitute, remove, insert);
    }
  }

  /** @type {EditOp[]} */
  const ops = [];
  let i = n;
  let j = m;
  let substitutions = 0;
  let insertions = 0;
  let deletions = 0;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0) {
      const same = reference[i - 1] === hypothesis[j - 1];
      const cost = same ? 0 : 1;
      if (dp[i * width + j] === dp[(i - 1) * width + (j - 1)] + cost) {
        ops.push({
          type: same ? 'equal' : 'substitution',
          refToken: reference[i - 1], hypToken: hypothesis[j - 1],
          refIndex: i - 1, hypIndex: j - 1,
        });
        if (!same) substitutions += 1;
        i -= 1;
        j -= 1;
        continue;
      }
    }
    if (i > 0 && dp[i * width + j] === dp[(i - 1) * width + j] + 1) {
      ops.push({ type: 'deletion', refToken: reference[i - 1], hypToken: null, refIndex: i - 1, hypIndex: null });
      deletions += 1;
      i -= 1;
      continue;
    }
    ops.push({ type: 'insertion', refToken: null, hypToken: hypothesis[j - 1], refIndex: null, hypIndex: j - 1 });
    insertions += 1;
    j -= 1;
  }
  ops.reverse();
  return { ops, substitutions, insertions, deletions, distance: substitutions + insertions + deletions };
}

/**
 * 字错率。参考文本为空时返回 `applicable: false`（工单要求「无正式口播的样本字错率记不适用」），
 * 并把识别出的字数单列，便于看「凭空多说了多少字」。
 * @param {string} reference
 * @param {string} hypothesis
 */
export function characterErrorRate(reference, hypothesis) {
  const refTokens = tokenize(reference);
  const hypTokens = tokenize(hypothesis);
  const alignment = alignTokens(refTokens, hypTokens);
  const referenceLength = refTokens.length;
  if (referenceLength === 0) {
    return {
      applicable: false,
      referenceLength: 0,
      recognizedLength: hypTokens.length,
      substitutions: alignment.substitutions,
      insertions: alignment.insertions,
      deletions: alignment.deletions,
      errors: alignment.distance,
      rate: null,
      /** 没有正式口播时单列的误识别字数。 */
      spuriousRecognizedLength: hypTokens.length,
      ops: alignment.ops,
    };
  }
  return {
    applicable: true,
    referenceLength,
    recognizedLength: hypTokens.length,
    substitutions: alignment.substitutions,
    insertions: alignment.insertions,
    deletions: alignment.deletions,
    errors: alignment.distance,
    rate: alignment.distance / referenceLength,
    spuriousRecognizedLength: 0,
    ops: alignment.ops,
  };
}

/** 把对齐结果渲染成可核对的「参考 → 识别」差异串（M 相同 / S 替换 / I 插入 / D 删除）。 */
export function renderAlignment(ops, perLine = 40) {
  const lines = [];
  let buffer = '';
  for (const op of ops) {
    const marker = op.type === 'equal' ? 'M' : op.type === 'substitution' ? 'S' : op.type === 'insertion' ? 'I' : 'D';
    const ref = op.refToken ?? '∅';
    const hyp = op.hypToken ?? '∅';
    buffer += op.type === 'equal' ? ref : `[${marker} ${ref}→${hyp}]`;
    if (buffer.length >= perLine) {
      lines.push(buffer);
      buffer = '';
    }
  }
  if (buffer) lines.push(buffer);
  return lines.join('\n');
}
