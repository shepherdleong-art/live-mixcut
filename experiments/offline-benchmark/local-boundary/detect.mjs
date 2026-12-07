/**
 * 本机有效片段检测（稳态 / 清晰度 / 遮挡突变 + 现场口令）。
 *
 * 算法版本：`local-steady-visual/1`
 *
 * ## 它测量什么
 * 从 64×64、10 fps 的灰度帧序列里算出三组信号，再按下列优先级给出一个连续有效片段：
 *   1. **口播分支**（`speech_asr`）：存在合法字级时间时，入点 = 首个正式台词词前 0.5 秒，
 *      出点 = 末个正式台词词后 0.2 秒。与 ADR-0009 第 2 条一致。
 *   2. **现场口令分支**（`non_speech_commands` / `non_speech_mixed_commands`）：
 *      开拍口令结束处为入点、停拍口令开始处为出点，该端偏移为零。与 ADR-0009 第 3、5 条一致。
 *   3. **稳态视觉分支**（`non_speech_visual_inset`）：先由稳态/清晰度/遮挡突变找出「连续可用段」，
 *      再套 ADR-0009 第 4 条的确定性偏移 —— 出点一律减 1 秒；入点仅当复核落到素材 0 秒边沿时加 1 秒。
 *
 * ## 端点证据的判定纪律
 * 只有「与整段背景明显分离」的扰动段才允许切段。判据三条同时成立：
 *   - 块变化占比的 p90 − p10 ≥ 0.25（画面运动确实分成两档，而不是整段都在动）；
 *   - 该段平均块变化占比 ≥ 整段中位数 + 0.20（比背景更明显）；
 *   - 该段至少 2 帧（0.2 秒），单帧尖峰按噪声丢弃。
 * 三条不成立时按「整段可用」处理，并把这个结论写进 `limitations`：
 * 检测不到可靠扰动不等于已经确认整段可用，只是**没有画面证据支持裁切**。
 *
 * ## 它不做什么
 * 它只**测量**，不替换 ADR-0009，也不写任何生产库。报告里同时列出未内缩的 `rawRangeUs`
 * 和可交付的 `finalRangeUs`，方便剪辑师判断偏移是否合理。
 *
 * ## 已知盲区（必须写进报告，不能装作没有）
 * - 64×64 灰度 + 10 fps 无法区分「主体大幅动作」与「机位运动」。用 8×8 块变化占比可以挡掉
 *   大部分局部动作，但「三脚架固定拍人」这种主体几乎占满画面的镜头仍可能被判为运镜。
 * - 失焦只按拉普拉斯方差的相对下降判定，浅景深（背景虚化）会被算成低清晰度，但只看相对突变。
 * - 没有色调/曝光曲线信息，纯白过曝与纯黑遮挡只按亮度阈值区分。
 * - 手持长镜头整段都在动时，本算法给不出端点，只能交复核。
 */

import { coefficientOfVariation, median, quantile } from './metrics.mjs';

function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export const LOCAL_BOUNDARY_ALGORITHM = 'local-steady-visual/1';

/** ADR-0009 的确定性偏移：出点一律减 1 秒，入点仅在素材 0 秒边沿时加 1 秒。 */
export const VISUAL_OUT_INSET_US = 1_000_000;
export const VISUAL_IN_INSET_AT_EDGE_US = 1_000_000;
/** 口播分支：开场气口 0.5 秒、收尾 0.2 秒（ADR-0009 2026-11-18 修订）。 */
export const SPEECH_HEAD_MARGIN_US = 500_000;
export const SPEECH_TAIL_MARGIN_US = 200_000;
/** 最终至少 13 个完整 25 fps 输出帧。 */
export const MIN_OUTPUT_FRAMES = 13;
export const OUTPUT_FPS = 25;
export const MIN_RANGE_US = Math.ceil((MIN_OUTPUT_FRAMES * 1_000_000) / OUTPUT_FPS);

/** 单帧亮度低于它算黑场。 */
const BLACK_MEAN = 12;
/** 黑场像素占比超过它算遮挡。 */
const BLACK_RATIO = 0.9;
/** 清晰度低于全局中位数的这个比例算失焦。 */
const BLUR_RATIO = 0.35;
/** 块变化占比的绝对下限，低于它不判运镜。 */
const BLOCK_MOTION_FLOOR = 0.3;
/** 块变化占比的 p90 − p10 小于它视为「整段运动均匀」，不给端点。 */
const UNIFORM_SPREAD = 0.25;
/** 扰动段要明显高于整段背景中位数这么多才算可信。 */
const SEGMENT_MARGIN = 0.2;
/** 扰动段最少帧数（10 fps 下 2 帧 = 0.2 秒）。 */
const SEGMENT_MIN_FRAMES = 2;
/** 扰动段之间小于这个间隔就合并（秒）。 */
const MERGE_GAP_SEC = 0.4;

/**
 * 把不稳定帧连成扰动段。
 * @param {boolean[]} unstable
 * @param {number} mergeGapFrames
 */
export function toSegments(unstable, mergeGapFrames) {
  /** @type {Array<{ fromFrame: number, toFrame: number }>} */
  const segments = [];
  for (let index = 0; index < unstable.length; index += 1) {
    if (!unstable[index]) continue;
    const last = segments.at(-1);
    if (last && index - last.toFrame - 1 <= mergeGapFrames) {
      last.toFrame = index;
    } else {
      segments.push({ fromFrame: index, toFrame: index });
    }
  }
  return segments;
}

function meanOf(values, from, to) {
  let sum = 0;
  let count = 0;
  for (let index = from; index <= to; index += 1) {
    sum += values[index] ?? 0;
    count += 1;
  }
  return count ? sum / count : 0;
}

/**
 * @typedef {{
 *   durationUs: number,
 *   fps: number,
 *   frameStats: Array<{ mean: number, blackRatio: number, laplacianVar: number }>,
 *   pairStats: Array<{ meanAbsDiff: number, changedBlockRatio: number }>,
 *   commands?: { start: { text: string, startUs: number, endUs: number } | null, end: { text: string, startUs: number, endUs: number } | null } | null,
 *   speech?: { status: string, words?: Array<{ text: string, startUs: number, endUs: number }>, speechConfirmed?: boolean } | null,
 *   videoDurationUs?: number | null,
 *   mergeGapSec?: number,
 * }} DetectInput
 */

/**
 * @param {DetectInput} input
 */
export function detectEffectiveRange(input) {
  const { durationUs, fps } = input;
  const frameStats = input.frameStats ?? [];
  const pairStats = input.pairStats ?? [];
  const frameCount = frameStats.length;
  const reasons = [];
  const limitations = [];

  if (!Number.isFinite(durationUs) || durationUs <= 0) return failed('缺少已核验的真实媒体长度');
  if (!Number.isFinite(fps) || fps <= 0) return failed('缺少合法帧率');
  if (frameCount === 0) return failed('抽帧序列为空（ffmpeg 未返回任何帧）');

  const blockMotion = pairStats.map(item => item.changedBlockRatio ?? 0);
  const sharpness = frameStats.map(item => item.laplacianVar ?? 0);
  const sharpnessMedian = median(sharpness);
  const background = median(blockMotion);
  const p10 = quantile(blockMotion, 0.1);
  const p90 = quantile(blockMotion, 0.9);
  const spread = p90 - p10;
  const uniformMotion = spread < UNIFORM_SPREAD;
  const blockThreshold = Math.max(BLOCK_MOTION_FLOOR, p10 + 0.5 * spread);
  const segmentFloor = Math.max(blockThreshold, background + SEGMENT_MARGIN);

  /** @type {string[]} */
  const unstableReason = new Array(frameCount).fill('');
  const motionUnstable = frameStats.map((frame, index) => {
    if (!uniformMotion && blockMotion[index] > blockThreshold) {
      unstableReason[index] = '机位运动';
      return true;
    }
    return false;
  });
  const blackUnstable = frameStats.map((frame, index) => {
    if (frame.blackRatio >= BLACK_RATIO || frame.mean < BLACK_MEAN) {
      unstableReason[index] = '黑场/遮挡';
      return true;
    }
    return false;
  });
  const blurUnstable = frameStats.map((frame, index) => {
    if (sharpnessMedian > 0 && sharpness[index] < BLUR_RATIO * sharpnessMedian) {
      unstableReason[index] = '失焦/虚化';
      return true;
    }
    return false;
  });

  const mergeGapFrames = Math.max(1, Math.round((input.mergeGapSec ?? MERGE_GAP_SEC) * fps));
  const motionSegments = toSegments(motionUnstable, mergeGapFrames);
  const credibleMotionSegments = motionSegments.filter(segment => {
    const length = segment.toFrame - segment.fromFrame + 1;
    const mean = meanOf(blockMotion, segment.fromFrame, segment.toFrame);
    return length >= SEGMENT_MIN_FRAMES && mean >= segmentFloor;
  });
  const dropped = motionSegments.length - credibleMotionSegments.length;
  if (dropped > 0) {
    reasons.push(`丢弃 ${dropped} 个不足 2 帧或未明显高于背景的疑似运动尖峰（按噪声处理）`);
  }

  /** @type {boolean[]} */
  const credibleUnstable = new Array(frameCount).fill(false);
  for (const segment of credibleMotionSegments) {
    for (let index = segment.fromFrame; index <= segment.toFrame; index += 1) credibleUnstable[index] = true;
  }
  for (let index = 0; index < frameCount; index += 1) {
    if (blackUnstable[index] || blurUnstable[index]) credibleUnstable[index] = true;
  }

  if (uniformMotion) {
    reasons.push(`整段画面变化均匀（块变化占比 p10=${p10.toFixed(2)}、p90=${p90.toFixed(2)}、差 ${spread.toFixed(2)} < ${UNIFORM_SPREAD}），没有画面证据支持裁切，按整段可用处理`);
    limitations.push('整段运动均匀时本算法不给端点：这表示「没有证据支持裁切」，不表示「已确认整段可用」');
  }

  const segments = toSegments(credibleUnstable, mergeGapFrames);
  const segmentDetails = segments.map(segment => {
    const kinds = new Set();
    for (let index = segment.fromFrame; index <= segment.toFrame; index += 1) {
      if (unstableReason[index]) kinds.add(unstableReason[index]);
    }
    return {
      fromFrame: segment.fromFrame,
      toFrame: segment.toFrame,
      fromUs: Math.round((segment.fromFrame * 1_000_000) / fps),
      toUs: Math.round(((segment.toFrame + 1) * 1_000_000) / fps),
      meanBlockMotion: Number(meanOf(blockMotion, segment.fromFrame, segment.toFrame).toFixed(4)),
      reasons: [...kinds],
    };
  });

  const leading = segmentDetails[0]?.fromFrame === 0 ? segmentDetails[0] : null;
  const trailing = segmentDetails.at(-1)?.toFrame === frameCount - 1 ? segmentDetails.at(-1) : null;
  const middle = segmentDetails.filter(segment => segment !== leading && segment !== trailing);
  const middleGapUs = middle.reduce((sum, segment) => sum + (segment.toUs - segment.fromUs), 0);

  // 稳态视觉端点：第一段开头扰动之后、最后一段结尾扰动之前。
  const visualInUs = leading ? leading.toUs : 0;
  const visualOutUs = trailing
    ? trailing.fromUs
    : Math.min(durationUs, Math.round((frameCount * 1_000_000) / fps));

  const speechWords = input.speech?.status === 'transcribed' ? input.speech.words ?? [] : [];
  const commands = input.commands ?? null;
  // 口播分支只对「已确认口播」的镜头生效（ADR-0009 第 2 条）。
  // 非口播镜头即使 ASR 返回了词（环境音、误识别），也只能用其中的现场口令，不能用词级时间定边界。
  const hasSpeech = (input.speech?.speechConfirmed ?? true) && speechWords.length > 0;
  const hasStartCommand = Boolean(commands?.start);
  const hasEndCommand = Boolean(commands?.end);

  /** @type {'speech_asr' | 'non_speech_commands' | 'non_speech_mixed_commands' | 'non_speech_visual_inset'} */
  let branch;
  let rawInUs;
  let rawOutUs;
  let inOffsetUs;
  let outOffsetUs;

  if (hasSpeech) {
    branch = 'speech_asr';
    const first = speechWords[0];
    const last = speechWords.at(-1) ?? first;
    rawInUs = (first.startUs ?? 0) - SPEECH_HEAD_MARGIN_US;
    rawOutUs = (last.endUs ?? durationUs) + SPEECH_TAIL_MARGIN_US;
    inOffsetUs = 0;
    outOffsetUs = 0;
    reasons.push(`口播分支：首个正式词 ${(first.startUs / 1_000_000).toFixed(3)}s 前留 ${SPEECH_HEAD_MARGIN_US / 1000}ms 气口，末词 ${(last.endUs / 1_000_000).toFixed(3)}s 后留 ${SPEECH_TAIL_MARGIN_US / 1000}ms`);
    limitations.push('口播入出点取决于 ASR 词级时间；ASR 缺测时本分支不可用，会降级到视觉分支');
  } else {
    branch = hasStartCommand && hasEndCommand ? 'non_speech_commands'
      : hasStartCommand || hasEndCommand ? 'non_speech_mixed_commands' : 'non_speech_visual_inset';
    rawInUs = hasStartCommand ? /** @type {number} */ (commands?.start?.endUs) : visualInUs;
    rawOutUs = hasEndCommand ? /** @type {number} */ (commands?.end?.startUs) : visualOutUs;
    inOffsetUs = hasStartCommand ? 0 : (rawInUs <= 0 ? VISUAL_IN_INSET_AT_EDGE_US : 0);
    outOffsetUs = hasEndCommand ? 0 : -VISUAL_OUT_INSET_US;
    if (hasStartCommand) {
      reasons.push(`开拍口令「${commands?.start?.text}」结束于 ${((commands?.start?.endUs ?? 0) / 1_000_000).toFixed(3)}s，入点偏移为零`);
    } else if (leading) {
      reasons.push(`入点由开头扰动段决定：${(leading.fromUs / 1_000_000).toFixed(3)}–${(leading.toUs / 1_000_000).toFixed(3)}s（${leading.reasons.join('/')}），取扰动结束处，不再内缩`);
    } else {
      reasons.push(`开头未检测到可信扰动，入点落在素材 0 秒边沿，按 ADR-0009 加 ${VISUAL_IN_INSET_AT_EDGE_US / 1000}ms 预卷`);
    }
    if (hasEndCommand) {
      reasons.push(`停拍口令「${commands?.end?.text}」开始于 ${((commands?.end?.startUs ?? 0) / 1_000_000).toFixed(3)}s，出点偏移为零`);
    } else if (trailing) {
      reasons.push(`出点由结尾扰动段决定：${(trailing.fromUs / 1_000_000).toFixed(3)}–${(trailing.toUs / 1_000_000).toFixed(3)}s（${trailing.reasons.join('/')}），再减 ${VISUAL_OUT_INSET_US / 1000}ms`);
    } else {
      reasons.push(`结尾未检测到可信扰动，出点取真实视频流结束处再减 ${VISUAL_OUT_INSET_US / 1000}ms`);
    }
  }

  if (input.speech?.status && input.speech.status !== 'transcribed') {
    reasons.push(`声音步骤降级：ASR 状态为 ${input.speech.status}，本次不采用口播分支`);
  } else if (!hasSpeech && speechWords.length > 0) {
    reasons.push(`该样本未确认为口播，ASR 的 ${speechWords.length} 个词级时间只用于现场口令，不用于定边界`);
  }

  const inUs = Math.min(durationUs, Math.max(0, Math.round(rawInUs + inOffsetUs)));
  // 绝不产出反向范围：内缩把出点推到入点之前时，出点夹到入点，范围判为不足并转人工。
  const outUs = Math.max(inUs, Math.min(durationUs, Math.round(rawOutUs + outOffsetUs)));

  let status = 'complete';
  if (middle.length > 0 && middleGapUs >= 1_000_000) {
    status = 'needs_manual';
    reasons.push(`中间存在 ${(middleGapUs / 1_000_000).toFixed(2)}s 明确不可用画面，按 ADR-0009 只能标为待确认连续的有效片段，需手动设置`);
  }
  if (!(outUs - inUs >= MIN_RANGE_US)) {
    status = 'needs_manual';
    reasons.push(`最终范围 ${((outUs - inUs) / 1_000_000).toFixed(3)}s 不足 ${MIN_OUTPUT_FRAMES} 个完整 ${OUTPUT_FPS}fps 输出帧（${MIN_RANGE_US / 1_000_000}s），按 ADR-0009 标为需手动设置`);
  }

  const stableFrames = frameStats.filter((_, index) => !credibleUnstable[index]);
  const stableRatio = frameCount ? stableFrames.length / frameCount : 0;
  const sharpnessCv = coefficientOfVariation(stableFrames.map(item => item.laplacianVar));
  const separation = uniformMotion ? 0.25 : clamp01(spread / 0.45);
  const endEvidence = (kind) => (kind === 'command' ? 1 : kind === 'disturbance' ? 0.85 : 0.4);
  const endpointEvidence = (endEvidence(hasStartCommand ? 'command' : leading ? 'disturbance' : 'edge')
    + endEvidence(hasEndCommand ? 'command' : trailing ? 'disturbance' : 'edge')) / 2;
  const sharpnessStability = 1 - clamp01(sharpnessCv);
  const confidenceScore = 0.3 * separation + 0.3 * endpointEvidence + 0.2 * sharpnessStability + 0.2 * clamp01(stableRatio);
  const highConfidence = confidenceScore >= 0.62 && status === 'complete' && middleGapUs < 1_000_000;

  if (stableRatio < 0.5) limitations.push(`稳定画面仅占 ${(stableRatio * 100).toFixed(0)}%，整段几乎都在动，端点证据弱`);
  if (sharpnessCv > 0.5) limitations.push(`清晰度变异系数 ${sharpnessCv.toFixed(2)} 偏大，可能全程存在景深/对焦变化`);
  if (!hasSpeech && !hasStartCommand && !hasEndCommand && !leading && !trailing) {
    limitations.push('两端都没有口令也没有可信扰动：本机只给出「整段可用」这一种结论，无法判断真实起幅');
  }

  return {
    algorithm: LOCAL_BOUNDARY_ALGORITHM,
    status,
    branch,
    durationUs,
    rawRangeUs: { inUs: Math.round(rawInUs), outUs: Math.round(rawOutUs) },
    offsetsUs: { inUs: inOffsetUs, outUs: outOffsetUs },
    finalRangeUs: { inUs, outUs },
    rangeDurationUs: outUs - inUs,
    outputFrames: Math.floor(((outUs - inUs) * OUTPUT_FPS) / 1_000_000),
    confidence: highConfidence ? 'high' : 'review',
    confidenceScore: Number(confidenceScore.toFixed(4)),
    confidenceParts: { separation, endpointEvidence, sharpnessStability, coverage: clamp01(stableRatio) },
    reasons,
    limitations,
    evidence: {
      fps,
      frameCount,
      stableRatio: Number(stableRatio.toFixed(4)),
      uniformMotion,
      blockMotion: {
        p10: Number(p10.toFixed(4)), p90: Number(p90.toFixed(4)), spread: Number(spread.toFixed(4)),
        background: Number(background.toFixed(4)), threshold: Number(blockThreshold.toFixed(4)), segmentFloor: Number(segmentFloor.toFixed(4)),
      },
      sharpnessMedian: Number(sharpnessMedian.toFixed(4)),
      sharpnessCv: Number(sharpnessCv.toFixed(4)),
      segments: segmentDetails,
      leadingDisturbanceUs: leading ? leading.toUs - leading.fromUs : 0,
      trailingDisturbanceUs: trailing ? trailing.toUs - trailing.fromUs : 0,
      middleGapUs,
    },
  };
}

function failed(reason) {
  return {
    algorithm: LOCAL_BOUNDARY_ALGORITHM,
    status: 'failed',
    branch: null,
    durationUs: 0,
    rawRangeUs: { inUs: 0, outUs: 0 },
    offsetsUs: { inUs: 0, outUs: 0 },
    finalRangeUs: { inUs: 0, outUs: 0 },
    rangeDurationUs: 0,
    outputFrames: 0,
    confidence: 'review',
    confidenceScore: 0,
    confidenceParts: { separation: 0, endpointEvidence: 0, sharpnessStability: 0, coverage: 0 },
    reasons: [reason],
    limitations: [],
    evidence: null,
  };
}
