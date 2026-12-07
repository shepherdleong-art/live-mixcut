/**
 * 现场口令定位与命中统计。
 *
 * 口令词表与「孤立成句才裁切」的判定**直接复用生产实现**
 * `lib/media-core/effective-boundary-policy.ts` 的 `readBoundaryFilmingCommands`，
 * 保证实验口径与现行规则逐字一致（含「三二一开」「三二一来」「三二一走」「三秒走」「OK」「卡」，
 * 以及同一条素材多次开拍时取最后一次开拍、配对之后第一条停拍）。
 */

import { readBoundaryFilmingCommands } from '../../../lib/media-core/effective-boundary-policy.ts';

/**
 * @typedef {{
 *   valid: boolean,
 *   start: { text: string, startUs: number, endUs: number } | null,
 *   end: { text: string, startUs: number, endUs: number } | null,
 *   reason: string | null,
 * }} CommandDetection
 */

/**
 * @param {{ status?: string, text?: string, words?: Array<{ text: string, startUs: number, endUs: number }> } | null} speech
 * @param {number} durationUs
 * @param {string | null} [plannedLine]
 * @returns {CommandDetection}
 */
export function detectFilmingCommands(speech, durationUs, plannedLine = null) {
  if (!speech || speech.status !== 'transcribed' || !Array.isArray(speech.words) || speech.words.length === 0) {
    return {
      valid: false, start: null, end: null,
      reason: speech?.status === 'no_audio_stream' ? '无音轨，无法检测口令'
        : speech?.status === 'no_speech' ? '识别服务判定无人声'
          : '缺少合法词级时间，无法检测口令',
    };
  }
  if (!Number.isSafeInteger(durationUs) || durationUs <= 0) {
    return { valid: false, start: null, end: null, reason: '缺少已核验的真实音频长度' };
  }
  const result = readBoundaryFilmingCommands(
    { status: 'transcribed', text: speech.text ?? '', words: speech.words },
    durationUs,
    plannedLine ?? '',
  );
  if (!result.valid) {
    return { valid: false, start: null, end: null, reason: 'ASR 时间戳非法（越界、倒退或与台词不一致），未采用口令' };
  }
  const pick = command => (command ? { text: command.text, startUs: command.startUs, endUs: command.endUs } : null);
  return { valid: true, start: pick(result.start), end: pick(result.end), reason: null };
}

/**
 * @typedef {{
 *   start: { startUs: number, endUs: number } | null,
 *   end: { startUs: number, endUs: number } | null,
 * }} CommandTruth
 */

/**
 * 口令命中统计。
 *
 * - 开拍命中：人工记录有开拍口令，且检测到的开拍口令结束处（= 入点基准）与人工口令结束处之差 ≤ 容差。
 * - 停拍命中：人工记录有停拍口令，且检测到的停拍口令开始处（= 出点基准）与人工口令开始处之差 ≤ 容差。
 * - 无口令端误报：人工记录该端没有口令，但检测出该端口令。
 * @param {{ truth: CommandTruth, detected: CommandDetection, toleranceUs: number }} input
 */
export function scoreCommands({ truth, detected, toleranceUs }) {
  const sides = [
    { side: 'start', label: '开拍', truthPointUs: truth?.start?.endUs ?? null, detectedPointUs: detected.start?.endUs ?? null, detectedText: detected.start?.text ?? null },
    { side: 'end', label: '停拍', truthPointUs: truth?.end?.startUs ?? null, detectedPointUs: detected.end?.startUs ?? null, detectedText: detected.end?.text ?? null },
  ];
  const details = sides.map(({ side, label, truthPointUs, detectedPointUs, detectedText }) => {
    const truthHasCommand = Number.isSafeInteger(truthPointUs);
    if (truthHasCommand) {
      const hit = Number.isSafeInteger(detectedPointUs)
        && Math.abs(/** @type {number} */ (detectedPointUs) - /** @type {number} */ (truthPointUs)) <= toleranceUs;
      return {
        side, label, truthHasCommand, detectedHasCommand: Number.isSafeInteger(detectedPointUs),
        truthPointUs, detectedPointUs, detectedText,
        signedErrorUs: Number.isSafeInteger(detectedPointUs) ? /** @type {number} */ (detectedPointUs) - /** @type {number} */ (truthPointUs) : null,
        outcome: hit ? 'hit' : Number.isSafeInteger(detectedPointUs) ? 'miss' : 'miss',
      };
    }
    return {
      side, label, truthHasCommand, detectedHasCommand: Number.isSafeInteger(detectedPointUs),
      truthPointUs: null, detectedPointUs, detectedText, signedErrorUs: null,
      outcome: Number.isSafeInteger(detectedPointUs) ? 'false_positive' : 'true_negative',
    };
  });
  const start = details[0];
  const end = details[1];
  const startTruth = details.filter(item => item.truthHasCommand && item.side === 'start').length;
  const endTruth = details.filter(item => item.truthHasCommand && item.side === 'end').length;
  const noCommandSides = details.filter(item => !item.truthHasCommand);
  return {
    details,
    startCommandTruthCount: startTruth,
    startHitCount: start.outcome === 'hit' ? 1 : 0,
    endCommandTruthCount: endTruth,
    endHitCount: end.outcome === 'hit' ? 1 : 0,
    noCommandSideCount: noCommandSides.length,
    falsePositiveCount: noCommandSides.filter(item => item.outcome === 'false_positive').length,
  };
}

/** 把逐条结果汇总成全批口径。 */
export function aggregateCommandScores(perSample) {
  const totals = {
    startCommandTruthCount: 0, startHitCount: 0,
    endCommandTruthCount: 0, endHitCount: 0,
    noCommandSideCount: 0, falsePositiveCount: 0,
    startFalsePositiveCount: 0, endFalsePositiveCount: 0,
    startMissCount: 0, endMissCount: 0,
  };
  for (const item of perSample) {
    totals.startCommandTruthCount += item.startCommandTruthCount;
    totals.startHitCount += item.startHitCount;
    totals.endCommandTruthCount += item.endCommandTruthCount;
    totals.endHitCount += item.endHitCount;
    totals.noCommandSideCount += item.noCommandSideCount;
    totals.falsePositiveCount += item.falsePositiveCount;
    if (item.details[0].outcome === 'false_positive') totals.startFalsePositiveCount += 1;
    if (item.details[1].outcome === 'false_positive') totals.endFalsePositiveCount += 1;
    if (item.details[0].outcome === 'miss') totals.startMissCount += 1;
    if (item.details[1].outcome === 'miss') totals.endMissCount += 1;
  }
  return {
    ...totals,
    startHitRate: totals.startCommandTruthCount ? totals.startHitCount / totals.startCommandTruthCount : null,
    endHitRate: totals.endCommandTruthCount ? totals.endHitCount / totals.endCommandTruthCount : null,
    falsePositiveRate: totals.noCommandSideCount ? totals.falsePositiveCount / totals.noCommandSideCount : null,
  };
}
