import fs from 'node:fs';
import path from 'node:path';
import {
  COMBINED_VISUAL_BOUNDARY_METHOD, readAutomaticVideoBoundaryFacts, resolveAutomaticVideoBoundary,
  type AutomaticVideoBoundaryPolicy, type VideoAutomaticBoundaryFacts,
} from '../effective-boundary-policy.ts';
import { isCurrentLunaFinalMethod } from '../luna-boundary/final-method.ts';
import { INLINE_FORMAL_TAIL_METHOD, readInlineFormalTail, type InlineFormalTailObservation } from '../luna-boundary/formal-tail.ts';
import {
  VIDEO_ACTION_EVIDENCE_VERSION, readVideoActionEvidence,
  type VideoActionEvidence, type VideoActionFact, type VideoActionFactKind,
} from '../action-evidence.ts';
export { VIDEO_ACTION_EVIDENCE_VERSION, readVideoActionEvidence, validateVideoActionEvidence,
  type VideoActionEvidence, type VideoActionFact, type VideoActionFactKind } from '../action-evidence.ts';
import { runFfmpeg, probeVideoStreamTiming } from '../../ffmpeg.ts';
import { processLifecycle } from '../../process-lifecycle.ts';
import { withMediaLane } from '../media-work-pool.ts';
import { FORMULA_MATERIAL_FOLDER_METHOD } from '../../live-mixcut/formula/material-folders.ts';
import {
  MATERIAL_VISION_GRID_METHOD, materialActionWindow, prepareMaterialActionGrids, prepareMaterialVisionGrid,
  prepareMaterialIndependentFrames, type MaterialGridCapacity, type MaterialGridImageReport,
} from './material-vision-grid.ts';
import type { MaterialSteadyEdges } from './material-steady-edges.ts';
import { prepareLunaVideo } from '../luna-boundary/probe.ts';
import { resolveVisionImageCapacity } from '../vision-image-capacity.ts';
import {
  buildVideoAnalysisPrompt, buildVideoBoundaryReviewPrompt, buildVideoFolderClassificationPrompt,
  videoActionFrameLabel, videoActionFrameStepUs, videoBoundaryReviewFrameLabel,
  VIDEO_ACTION_MAX_FRAMES, VIDEO_ANALYSIS_SYSTEM_PROMPT, VIDEO_BOUNDARY_REVIEW_EDGE_WINDOW_US,
  VIDEO_BOUNDARY_REVIEW_FRAMES_PER_EDGE, VIDEO_BOUNDARY_REVIEW_MAX_FRAMES, VIDEO_BOUNDARY_REVIEW_SYSTEM_PROMPT,
  VIDEO_FOLDER_CLASSIFICATION_SYSTEM_PROMPT, VIDEO_GRID_ANALYSIS_SYSTEM_PROMPT,
  VIDEO_SELLING_POINT_ANALYSIS_SYSTEM_PROMPT,
  type VideoActionFrame, type VideoBoundaryReviewFrame,
} from './video-analysis-prompt.ts';
import {
  MATERIAL_SELLING_POINT_EVIDENCE_SET_VERSION, MATERIAL_SELLING_POINT_SAMPLE_COUNT,
  normalizeSellingPointVisionEvidence, type MaterialSellingPointEvidenceSet,
  type SellingPointVisionRequest,
} from '../../live-mixcut/formula/material-selling-point-evidence.ts';

export {
  VIDEO_ACTION_MAX_FRAMES, VIDEO_BOUNDARY_REVIEW_EDGE_WINDOW_US,
  VIDEO_BOUNDARY_REVIEW_FRAMES_PER_EDGE, VIDEO_BOUNDARY_REVIEW_MAX_FRAMES,
  videoActionFrameStepUs,
} from './video-analysis-prompt.ts';

/**
 * 画面观察缓存版本；自动有效片段使用独立的策略或事实方法，不重做已成功的视觉观察。
 * 抽帧侧保留真实首末帧与时间戳核对（见 VideoFrameCoverage），边界侧由 Luna 事实决定。
 */
export const VIDEO_BOUNDARY_ANALYSIS_METHOD = 'boundary-frames/5';
/** 旧导入仍引用这个名字；与正片边界方法同值，避免同时存在两套方法版本。 */
export const VIDEO_ACTION_ANALYSIS_METHOD = VIDEO_BOUNDARY_ANALYSIS_METHOD;

/**
 * 端点覆盖事实：这次实际发了哪些图、首尾是否看到真实可解码画面。
 * 只记录抽帧事实，不把请求窗口的起止当成已经观察到的画面。
 */
export interface VideoFrameCoverage {
  /** 实际发送的图片数量，必须与 frames 长度一致。 */
  frameCount: number;
  /** 第一张和最后一张实际图片的时间。 */
  firstFrameUs: number;
  lastFrameUs: number;
  /** 这次实际发送的全部图片时间，按时间递增；用于和抽帧数量、尾部长度相互核对。 */
  frameTimesUs: number[];
  /** 素材首个/最后可解码画面的实际时间；无法探测时为 null。 */
  firstDecodableUs: number | null;
  lastDecodableUs: number | null;
  /** 实际图片是否覆盖首个/最后可解码画面。 */
  coversFirst: boolean;
  coversLast: boolean;
  /** 名义抽帧间隔和相邻图片的最大实际间隔。 */
  stepUs: number;
  maxGapUs: number;
  /** 抽帧或时间戳异常；非空时帧号不能可靠对应原片，边界记未完成。 */
  problems: string[];
}

/** 抽帧时间与探测到的可解码边界相差不超过 50 毫秒就算实际看到。 */
const VIDEO_FRAME_ENDPOINT_TOLERANCE_US = 50_000;

/** showinfo 每帧输出一行 pts_time；-copyts 下是素材绝对时间，可能有负值。 */
function showinfoFrameTimes(stderr: string): number[] {
  const times: number[] = [];
  const pattern = /pts_time:(-?\d+(?:\.\d+)?)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(stderr)) !== null) {
    const seconds = Number(match[1]);
    if (Number.isFinite(seconds)) times.push(Math.round(seconds * 1_000_000));
  }
  return times;
}

/**
 * -frames:v 在输出端截断，滤镜可能多处理一两张才停；多出的尾部时间戳没有对应图片。
 * 只有时间戳少于图片、或明显多于图片时才说明抽帧结果不能核对。
 */
function frameTimeCountMismatch(imageCount: number, timeCount: number): boolean {
  return timeCount < imageCount || timeCount > imageCount + 2;
}

/**
 * 检查覆盖记录和实际图片能否互相核对。
 * 这里只返回“帧号不能对应原片”的问题；端点没看到由 coversFirst/coversLast 表达。
 */
export function videoFrameCoverageProblems(coverage: VideoFrameCoverage | null | undefined,
  frames: readonly VideoActionFrame[], durationUs: number): string[] {
  if (!coverage) return ['缺少端点覆盖记录'];
  const problems = [...coverage.problems];
  if (coverage.frameCount !== frames.length) {
    problems.push(`端点覆盖记录 ${coverage.frameCount} 张与实际图片 ${frames.length} 张不一致`);
  }
  if (!Array.isArray(coverage.frameTimesUs) || coverage.frameTimesUs.length !== coverage.frameCount) {
    problems.push('端点覆盖记录的图片时间数量与抽帧数量不一致');
  }
  if (!frames.length) {
    problems.push('没有可用的观察图片');
  } else {
    if (Math.abs(frames[0].timeUs - coverage.firstFrameUs) > 1_000) {
      problems.push('覆盖记录的首帧时间与第一张实际图片不一致');
    }
    if (Math.abs(frames[frames.length - 1].timeUs - coverage.lastFrameUs) > 1_000) {
      problems.push('覆盖记录的末帧时间与最后一张实际图片不一致');
    }
    for (const [index, frame] of frames.entries()) {
      if (frame.timeUs < 0 || frame.timeUs > Math.max(0, durationUs) + 1_000) {
        problems.push(`第 ${index + 1} 张图片时间 ${(frame.timeUs / 1_000_000).toFixed(3)} 秒不在素材范围内`);
        break;
      }
      if (index > 0 && frame.timeUs <= frames[index - 1].timeUs) {
        problems.push('图片时间没有严格递增，帧号无法对应原片');
        break;
      }
    }
  }
  return [...new Set(problems)];
}


interface RawAnalysis {
  summary?: unknown;
  sellingPoints?: unknown;
  semanticTags?: unknown;
  qualityIssues?: unknown;
  coverFrames?: unknown;
  action?: unknown;
  actions?: unknown;
  folders?: unknown;
  speech?: unknown;
  effectiveRange?: unknown;
  finalSecond?: unknown;
  sellingPointEvidence?: unknown;
}

/** 模型给的动作打点，已从帧编号换成素材里的时间。 */
export interface VideoActionMarks {
  description: string;
  /** 图里是否真的看到了文件名说的动作。 */
  seen: boolean;
  kind: 'discrete' | 'continuous';
  /** 最关键的那一下开始的时间；动作打点从这里算起，不再直接决定有效片段。 */
  startUs: number;
  doneUs: number | null;
  /** 画面能用到的地方；动作打点到这里为止。 */
  endUs: number;
  prepUs: [number, number] | null;
  reason: string;
  stepUs: number;
  localRefinement?: { status: 'complete' | 'needs_evidence'; startFramesUs: number[]; doneFramesUs: number[] };
}

export type VideoEffectiveBoundaryStatus =
  | 'model_entire' | 'partial' | 'reviewed_entire' | 'reviewed_partial' | 'incomplete' | 'automatic';

/** 正片边界依据：为什么从这里进入正式状态、为什么在这里退出正式状态。 */
export interface VideoEffectiveBoundaryEvidence {
  startReason: string;
  endReason: string;
  startEvidence: string[];
  endEvidence: string[];
  /** 当前规则是否命中拍摄口令；旧复核记录保留当时模型的 audioUsed。 */
  usedAudioEvidence: boolean;
  /** 是否经过首尾局部复核。 */
  reviewed: boolean;
}

/**
 * 有效片段边界：旧记录按 policy 或无 policy 的旧视觉语义解释；新事实在 automaticFacts。
 * incomplete 时 startUs/endUs 为 null，调用方绝不能回退成整段。
 */
export interface VideoEffectiveBoundary {
  /** 旧口令／首尾一秒策略；缺失不表示记录一定更旧，须结合 automaticFacts 和 method 判断。 */
  policy?: AutomaticVideoBoundaryPolicy;
  /** 新版本化自动边界事实；旧视觉记录和旧口令策略都没有这个字段。 */
  automaticFacts?: VideoAutomaticBoundaryFacts;
  status: VideoEffectiveBoundaryStatus;
  startUs: number | null;
  endUs: number | null;
  evidence: VideoEffectiveBoundaryEvidence;
  /** 旧模型的原始 effectiveRange；当前规则的来源记录在 policy。 */
  raw: unknown;
  /** 程序修正记录：缺字段、非法帧号、顺序修正、时间夹取。 */
  corrections: string[];
  /** 票 03：首尾局部复核的前后边界、依据、声音证据和调用记录。 */
  review?: VideoBoundaryReviewRecord;
}

/** 首尾窗口内的词级线索；只用于复核上下文，绝不单独决定裁切。 */
export interface VideoBoundarySpeechCue {
  text: string; startUs: number; endUs: number; window: 'head' | 'tail';
}
export interface VideoBoundarySpeechContext {
  cues: VideoBoundarySpeechCue[];
  cleaned: {
    headCutEndUs: number | null; tailCutStartUs: number | null;
    removedHead: string[]; removedTail: string[];
  } | null;
}

export interface VideoBoundaryReviewRecord {
  method: string;
  /** reviewed=已给出复核结论；uncertain=模型明确无法确定；failed=复核调用/解析失败。 */
  status: 'reviewed' | 'uncertain' | 'failed';
  kind: 'entire' | 'partial' | 'uncertain' | null;
  reason: string;
  evidence: {
    startReason: string; endReason: string; startEvidence: string[]; endEvidence: string[];
  };
  audio: { used: boolean; cueCount: number };
  /** 复核前的边界快照。 */
  before: { status: VideoEffectiveBoundaryStatus; startUs: number | null; endUs: number | null };
  /** 复核后的边界；失败或不确定时明确未完成。 */
  after: { status: VideoEffectiveBoundaryStatus; startUs: number | null; endUs: number | null } | null;
  /** 这次复核实际发出的局部图片数量和首尾时间范围，不记录图片内容。 */
  request?: {
    images: number;
    headWindowUs: [number, number];
    tailWindowUs: [number, number];
    /** 实际发出图片的时间；不是窗口起止。 */
    frameTimesUs: number[];
    /** 首尾端点覆盖事实；整段结论必须有它。 */
    coverage?: VideoFrameCoverage;
    providerId?: string; model?: string;
  };
  /** 复核模型原始返回，保存判断过程。 */
  raw?: unknown;
  /** 失败原因；只在该条失败时出现。 */
  message?: string;
  corrections?: string[];
}

interface VideoCombinedBoundaryEdge {
  timeUs: number | null;
  certainty: 'clear' | 'uncertain';
  reason: string;
  sparseClaim?: true;
}

export interface VideoCombinedBoundaryObservation {
  method: typeof COMBINED_VISUAL_BOUNDARY_METHOD;
  continuous: boolean | null;
  start: VideoCombinedBoundaryEdge;
  end: VideoCombinedBoundaryEdge;
}

export interface VideoContentAnalysis {
  analysisEvidence?: { method: string; sourceId: string };
  /** 旧分析没有这些项：method、durationUs、frameStepUs、action、speechObservation、boundary。 */
  method?: string;
  imageLayout?: typeof MATERIAL_VISION_GRID_METHOD;
  /** 每张宫格的实际像素与字节：验收与容量报告用，旧分析没有。 */
  imageReports?: MaterialGridImageReport[];
  steadyEdges?: MaterialSteadyEdges;
  durationUs?: number;
  /** 全片观察时的抽帧间隔；用于判断长素材是否需要局部复核。 */
  frameStepUs?: number;
  /** 视频流起点；showinfo 绝对时间减去它才是 0 起时间。旧分析没有，按 0 兼容。 */
  videoStartUs?: number;
  /** 全片观察实际抽出的图片时间、数量与端点覆盖；整段结论必须有它。 */
  frameCoverage?: VideoFrameCoverage;
  combinedBoundary?: VideoCombinedBoundaryObservation;
  inlineFormalTail?: InlineFormalTailObservation;
  summary: string;
  sellingPoints: string[];
  semanticTags: string[];
  /** 由 boundary 派生；boundary 未完成时为空数组，不回退整段。 */
  usableRanges: Array<{ startUs: number; endUs: number; qualityScore: number }>;
  qualityIssues: string[];
  coverFrameTimesUs: number[];
  scenes: Array<{ startUs: number; endUs: number; description: string; labels: string[]; qualityScore: number }>;
  action?: VideoActionMarks;
  /** 02：版本化动作/状态事实列表（可选；旧分析没有，不能据此推定已验证）。 */
  actionEvidence?: VideoActionEvidence;
  /** 正片边界；旧分析没有。incomplete 表示边界步骤未完成，不等于整段有效。 */
  boundary?: VideoEffectiveBoundary;
  /** 只见画面的事实：是否明确看到人物对镜头说话；背景交谈、画外音不算。 */
  speechObservation?: VideoSpeechObservation;
  /** 模型给的原始用途值，未做词表校验；服务端归类时统一去重、记录词表外值。 */
  folders?: unknown;
  /** 产生 folders 时使用的用途词表版本；旧分析没有该字段，视为旧词表。 */
  foldersMethod?: string;
  /**
   * 工单 03：方案 C 定向首轮保存的版本化逐项卖点画面证据（按库版本/摘要需求指纹/模型配置绑定）。
   * 旧通用观察没有这个字段；缺它时不得推定任何定向结论。
   */
  sellingPointEvidence?: MaterialSellingPointEvidenceSet;
}

export function readVideoCombinedBoundary(raw: unknown, frames: readonly VideoActionFrame[],
  durationUs: number, coverage: VideoFrameCoverage): VideoCombinedBoundaryObservation {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const mapped = videoFrameCoverageProblems(coverage, frames, durationUs).length === 0;
  const readEdge = (edge: 'start' | 'end'): VideoCombinedBoundaryEdge => {
    const input = value[edge];
    const result = input && typeof input === 'object' ? input as Record<string, unknown> : {};
    const reason = typeof result.reason === 'string' ? result.reason.trim().slice(0, 300) : '';
    const index = typeof result.frame === 'number' && Number.isSafeInteger(result.frame) ? result.frame - 1 : -1;
    const frame = mapped && index >= 0 ? frames[index] : undefined;
    if (!frame) return { timeUs: null, certainty: 'uncertain', reason };
    const atFileEdge = edge === 'start' ? index === 0 && coverage.coversFirst
      : index === frames.length - 1 && coverage.coversLast;
    const neighbor = frames[index + (edge === 'start' ? -1 : 1)];
    // Sparse samples can guide the denser review, but cannot establish a transition by themselves.
    const supported = atFileEdge || Boolean(neighbor && Math.abs(neighbor.timeUs - frame.timeUs) <= 500_000);
    return {
      timeUs: atFileEdge ? (edge === 'start' ? 0 : durationUs) : frame.timeUs,
      certainty: result.certainty === 'clear' && supported && reason ? 'clear' : 'uncertain',
      reason,
      ...(result.certainty === 'clear' && !supported && reason ? { sparseClaim: true } : {}),
    };
  };
  const start = readEdge('start');
  const end = readEdge('end');
  if (start.certainty === 'clear' && end.certainty === 'clear'
    && start.timeUs !== null && end.timeUs !== null && start.timeUs >= end.timeUs) {
    return { method: COMBINED_VISUAL_BOUNDARY_METHOD, continuous: null,
      start: { ...start, certainty: 'uncertain' }, end: { ...end, certainty: 'uncertain' } };
  }
  return { method: COMBINED_VISUAL_BOUNDARY_METHOD,
    continuous: mapped && typeof value.continuous === 'boolean' ? value.continuous : null, start, end };
}

export interface VideoSpeechObservation {
  onCamera: 'yes' | 'no' | 'unknown';
  reason: string;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean) : [];
}

export function readVideoSpeechObservation(raw: unknown): VideoSpeechObservation {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const onCamera = value.onCamera === 'yes' || value.onCamera === 'no' ? value.onCamera : 'unknown';
  return {
    onCamera,
    reason: typeof value.reason === 'string' ? value.reason.trim().slice(0, 300) : '',
  };
}

/** 模型回的帧编号换成时间；编号不在这次抽出的帧里就不认。 */
export function readVideoActionMarks(raw: unknown, frames: readonly VideoActionFrame[], durationUs: number, stepUs: number,
  actualSpacing = false): VideoActionMarks {
  const value = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const at = (index: unknown): number | null => {
    const number = Number(index);
    return Number.isInteger(number) && number >= 1 && number <= frames.length ? frames[number - 1].timeUs : null;
  };
  const prep = Array.isArray(value.prepFrames) && value.prepFrames.length === 2 ? value.prepFrames.map(at) : null;
  const prepUs: [number, number] | null = prep && prep[0] !== null && prep[1] !== null && prep[1] >= prep[0]
    ? [prep[0], prep[1]] : null;
  // 认不出开始那一帧：从铺垫之后的第一帧算起；铺垫也没有，就从头算。
  const afterPrep = prepUs ? frames.find(frame => frame.timeUs > prepUs[1])?.timeUs ?? null : null;
  const startUs = at(value.startFrame) ?? afterPrep ?? 0;
  // 能用的最后一帧和下一帧之间取中点；最后一帧都能用，就用到素材结尾。
  const endFrame = Number(value.endFrame);
  let endUs = durationUs;
  if (Number.isInteger(endFrame) && endFrame >= 1 && endFrame < frames.length) {
    const endFrameUs = frames[endFrame - 1].timeUs;
    const nextGap = actualSpacing ? frames[endFrame].timeUs - endFrameUs : stepUs;
    endUs = Math.min(durationUs, endFrameUs + Math.round(nextGap / 2));
  }
  if (endUs <= startUs) endUs = durationUs;
  const doneUs = at(value.doneFrame);
  return {
    description: typeof value.description === 'string' ? value.description.trim() : '',
    seen: value.seen !== false,
    kind: value.kind === 'continuous' ? 'continuous' : 'discrete',
    startUs,
    doneUs: doneUs !== null && doneUs >= startUs ? doneUs : null,
    endUs,
    prepUs,
    reason: typeof value.reason === 'string' ? value.reason.trim() : '',
    stepUs,
  };
}

/** 02：把模型返回的动作/状态事实列表里的帧号换成原片微秒。旧 action 完全不受影响。 */
export const VIDEO_ACTION_EVIDENCE_METHOD = 'video-action-evidence-frames/1';
export function readVideoActionFactsFromResponse(rawActions: unknown, frames: readonly VideoActionFrame[],
  durationUs: number, modelIdentity?: { providerId: string; model: string }): VideoActionEvidence | null {
  if (!Array.isArray(rawActions)) return null;
  const frameAt = (index: unknown): number | null => {
    const number = Number(index);
    return Number.isInteger(number) && number >= 1 && number <= frames.length ? frames[number - 1].timeUs : null;
  };
  const atEnd = (index: unknown): number => {
    const number = Number(index);
    if (!Number.isInteger(number) || number < 1 || number > frames.length) return durationUs;
    return number === frames.length ? durationUs : frames[number - 1].timeUs;
  };
  const facts: VideoActionFact[] = [];
  rawActions.slice(0, 64).forEach((entry, position) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return;
    const item = entry as Record<string, unknown>;
    const kind: VideoActionFactKind | null = item.kind === 'discrete' || item.kind === 'transition' ? 'transition'
      : item.kind === 'continuous' ? 'continuous' : item.kind === 'state' ? 'state' : null;
    const subject = typeof item.subject === 'string' ? item.subject.trim() : '';
    if (!kind || !subject) return;
    const text = (value: unknown): string | null => typeof value === 'string' && value.trim() ? value.trim().slice(0, 160) : null;
    const list = (value: unknown): string[] => Array.isArray(value)
      ? [...new Set(value.filter((v): v is string => typeof v === 'string' && Boolean(v.trim())).map(v => v.trim().slice(0, 80)))].slice(0, 16) : [];
    const reasons = list(item.uncertainReasons).slice(0, 16);
    const evidenceFrom = Array.isArray(item.evidenceFrames) ? item.evidenceFrames : Array.isArray(item.evidenceTimesUs) ? item.evidenceTimesUs : [];
    const evidenceTimesUs = [...new Set(evidenceFrom.map((value: unknown) =>
      typeof value === 'number' && !Number.isInteger(value) ? Math.round(value) : frameAt(value))
      .filter((value): value is number => value !== null))].sort((a, b) => a - b);
    const startUs = item.startFrame === undefined || item.startFrame === null ? null : frameAt(item.startFrame);
    const doneUs = item.doneFrame === undefined || item.doneFrame === null ? null : frameAt(item.doneFrame);
    const observedFromUs = frameAt(item.observedFromFrame ?? item.startFrame) ?? (typeof item.observedFromUs === 'number' ? Math.round(item.observedFromUs) : 0);
    const endUs = item.endFrame === undefined || item.endFrame === null
      ? (typeof item.endUs === 'number' ? Math.round(item.endUs) : durationUs) : atEnd(item.endFrame);
    facts.push({
      id: `a${position + 1}`, kind, subject,
      location: text(item.location), action: text(item.action),
      beforeStates: list(item.beforeStates), afterStates: list(item.afterStates),
      startUs: kind === 'transition' ? startUs : (startUs ?? observedFromUs),
      doneUs: kind === 'transition' ? doneUs : null,
      observedFromUs, endUs, evidenceTimesUs, uncertainReasons: reasons,
    });
  });
  return readVideoActionEvidence({
    version: VIDEO_ACTION_EVIDENCE_VERSION, method: VIDEO_ACTION_EVIDENCE_METHOD,
    ...(modelIdentity ? { modelIdentity } : {}), facts,
  }, durationUs);
}

/** 正片边界换算成可用的有效片段；incomplete 或起止不合法时为空，绝不回退整段。 */
export function videoEffectiveUsableRanges(boundary: VideoEffectiveBoundary | null | undefined):
Array<{ startUs: number; endUs: number; qualityScore: number }> {
  if (boundary?.automaticFacts) {
    const read = readAutomaticVideoBoundaryFacts(boundary);
    const facts = read.facts;
    if (read.version !== 'luna_boundary_facts' || !facts
      || !isCurrentLunaFinalMethod(facts.cacheIdentity.method)
      || facts.status !== 'complete' || !facts.renderRangeUs) return [];
    for (const key of ['startUs', 'endUs'] as const) {
      const persisted = boundary[key];
      const expected = key === 'startUs' ? facts.renderRangeUs.startUs : facts.renderRangeUs.endUs;
      if (persisted !== null && persisted !== expected) return [];
    }
    return [{ startUs: facts.renderRangeUs.startUs, endUs: facts.renderRangeUs.endUs, qualityScore: 1 }];
  }
  if (!boundary || boundary.status === 'incomplete'
    || boundary.startUs === null || boundary.endUs === null || boundary.endUs <= boundary.startUs) return [];
  return [{ startUs: Math.round(boundary.startUs), endUs: Math.round(boundary.endUs), qualityScore: 1 }];
}

export function videoEffectiveBoundaryIsComplete(boundary: VideoEffectiveBoundary | null | undefined): boolean {
  return videoEffectiveUsableRanges(boundary).length > 0;
}

/**
 * 读模型返回的正片边界。kind 缺失/非法/uncertain、帧号非法或起止顺序错误都记 incomplete，
 * 并留下程序修正记录；不能把缺字段静默补成整段。
 */
export function readVideoEffectiveBoundary(raw: unknown, frames: readonly VideoActionFrame[],
  durationUs: number, stepUs: number, coverage?: VideoFrameCoverage | null): VideoEffectiveBoundary {
  const corrections: string[] = [];
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
  const text = (input: unknown, max = 300): string =>
    typeof input === 'string' ? input.trim().slice(0, max) : '';
  const list = (input: unknown): string[] => Array.isArray(input)
    ? input.filter((item): item is string => typeof item === 'string').map(item => item.trim()).filter(Boolean).slice(0, 8)
    : [];
  const reason = text(value?.reason);
  const evidence = {
    startReason: text(value?.startReason) || reason,
    endReason: text(value?.endReason) || reason,
    startEvidence: list(value?.startEvidence),
    endEvidence: list(value?.endEvidence),
    usedAudioEvidence: false,
    reviewed: false,
  };
  const incomplete = (): VideoEffectiveBoundary => ({
    status: 'incomplete', startUs: null, endUs: null, evidence, raw: value ?? raw, corrections,
  });
  if (!value) {
    corrections.push('缺少 effectiveRange');
    return incomplete();
  }
  const kind = value.kind;
  if (kind !== 'entire' && kind !== 'partial' && kind !== 'uncertain') {
    corrections.push(kind === undefined ? 'effectiveRange.kind 缺失' : `effectiveRange.kind 非法：${text(kind, 40)}`);
    return incomplete();
  }
  if (kind === 'uncertain') {
    corrections.push('模型无法确定正片边界（kind=uncertain）');
    return incomplete();
  }
  if (kind === 'entire') {
    if (durationUs <= 0) {
      corrections.push('素材时长无效，无法确认整段边界');
      return incomplete();
    }
    // 有抽帧覆盖记录时，整段有效必须实际看到首个和最后可解码画面，
    // 不能把未观察区间自动并入；没有覆盖记录的旧调用保持兼容。
    if (coverage) {
      const coverageProblems = videoFrameCoverageProblems(coverage, frames, durationUs);
      if (coverageProblems.length) corrections.push(...coverageProblems);
      if (!coverage.coversFirst) corrections.push('整段有效需要实际看到首个可解码画面，当前端点证据不足');
      if (!coverage.coversLast) corrections.push('整段有效需要实际看到最后可解码画面，当前端点证据不足');
      if (corrections.length) {
        corrections.push('整段结论缺少可核对的端点证据，按未完成处理');
        return incomplete();
      }
    }
    return { status: 'model_entire', startUs: 0, endUs: Math.round(durationUs), evidence, raw: value, corrections };
  }
  // 部分区间也要求帧时间能对应原片；端点没覆盖时仍可给部分区间，但不能扩到文件结尾。
  if (coverage) {
    const mappingProblems = videoFrameCoverageProblems(coverage, frames, durationUs);
    if (mappingProblems.length) {
      corrections.push(...mappingProblems);
      return incomplete();
    }
  }
  const frameTime = (index: unknown): number | null => {
    const number = Number(index);
    return Number.isInteger(number) && number >= 1 && number <= frames.length ? frames[number - 1].timeUs : null;
  };
  const startFrame = frameTime(value.startFrame);
  const endFrame = frameTime(value.endFrame);
  if (startFrame === null) {
    corrections.push(value.startFrame === undefined ? '缺少起点帧号' : `起点帧号非法：${text(value.startFrame, 40)}`);
  }
  if (endFrame === null) {
    corrections.push(value.endFrame === undefined ? '缺少终点帧号' : `终点帧号非法：${text(value.endFrame, 40)}`);
  }
  if (startFrame === null || endFrame === null) return incomplete();
  if (startFrame > endFrame) {
    corrections.push(`起点帧号晚于终点（顺序错误）：${String(value.startFrame)} > ${String(value.endFrame)}`);
    return incomplete();
  }
  if (startFrame === endFrame) {
    corrections.push('起点和终点是同一帧，无法形成有效区间');
    return incomplete();
  }
  const endFrameIndex = Number(value.endFrame);
  const nextFrame = frames[endFrameIndex] ?? null;
  let startUs = startFrame;
  // 终点取最后可用帧和下一张已观察帧的中点，绝不越过下一张；只有真实看到文件末尾时才允许 durationUs。
  let endUs = nextFrame
    ? Math.min(durationUs, Math.round((endFrame + nextFrame.timeUs) / 2))
    : coverage?.coversLast ? durationUs : endFrame;
  if (startUs < 0) { startUs = 0; corrections.push('起点时间夹取到 0'); }
  if (startUs > durationUs) { startUs = durationUs; corrections.push('起点时间夹取到素材结尾'); }
  if (endUs > durationUs) { endUs = durationUs; corrections.push('终点时间夹取到素材结尾'); }
  if (endUs <= startUs) {
    corrections.push('换算后的区间没有长度');
    return incomplete();
  }
  return { status: 'partial', startUs: Math.round(startUs), endUs: Math.round(endUs), evidence, raw: value, corrections };
}

/** 复核方法版本；保存在 boundary.review.method，便于以后升级。 */
export const VIDEO_BOUNDARY_REVIEW_METHOD = 'boundary-review/3';
/** 全片抽帧间隔达到 0.5 秒（约 25 秒以上素材）就认为过疏，需要首尾局部复核。 */
export const VIDEO_BOUNDARY_REVIEW_SPARSE_STEP_US = 500_000;
/**
 * 短视频（≤15 秒）的首尾复核窗口缩短到 2.4 秒并加密到 0.1 秒一张。
 * 轻微起手晃动和末段回拉通常不到 1 秒，全片 0.25–0.35 秒的间隔会直接漏掉。
 */
const VIDEO_BOUNDARY_REVIEW_DENSE_MAX_DURATION_US = 15_000_000;
const VIDEO_BOUNDARY_REVIEW_DENSE_WINDOW_US = 2_400_000;
const VIDEO_BOUNDARY_REVIEW_DENSE_STEP_US = 100_000;

export interface VideoBoundaryReviewWindows {
  head: { startUs: number; endUs: number };
  tail: { startUs: number; endUs: number };
  headFrames: number; tailFrames: number; totalFrames: number;
  headIntervalUs: number; tailIntervalUs: number;
}

/**
 * 复核只读首尾候选窗口：短视频各 2.4 秒、每 0.1 秒一张；长视频各最多 5 秒、
 * 至少 12 张（间隔不粗于 0.42 秒），且不疏于全片初判。窗口不重叠并夹在文件内。
 *
 * 初判是合法部分区间（含 reviewed_partial）时，开头窗口围绕初判起点、
 * 结尾窗口围绕初判终点，而不是固定看文件首尾；初判整段、未完成或缺失时
 * 仍看文件首尾。图片间隔不得比同一素材的全片初判更疏：按 frameStepUs 计算
 * 每边张数，单次复核总数不超过全片一次请求的 50 张。
 */
export function videoBoundaryReviewWindows(durationUs: number,
  boundary?: Pick<VideoEffectiveBoundary, 'status' | 'startUs' | 'endUs'> | null,
  frameStepUs?: number | null): VideoBoundaryReviewWindows {
  const duration = Math.max(0, Math.round(durationUs));
  const dense = duration > 0 && duration <= VIDEO_BOUNDARY_REVIEW_DENSE_MAX_DURATION_US;
  const windowUs = dense ? VIDEO_BOUNDARY_REVIEW_DENSE_WINDOW_US : VIDEO_BOUNDARY_REVIEW_EDGE_WINDOW_US;
  const maxRadius = Math.floor(windowUs / 2);
  // 短视频固定 0.1 秒一张；长视频以全片初判间隔为上限，缺省时按素材时长推算。
  const stepUs = dense
    ? VIDEO_BOUNDARY_REVIEW_DENSE_STEP_US
    : Math.max(50_000, Math.round(frameStepUs && frameStepUs > 0 ? frameStepUs : videoActionFrameStepUs(duration)));
  const partial = boundary
    && (boundary.status === 'partial' || boundary.status === 'reviewed_partial')
    && boundary.startUs !== null && boundary.endUs !== null
    && boundary.endUs > boundary.startUs
    && boundary.startUs >= 0 && boundary.endUs <= duration
    ? { startUs: Math.round(boundary.startUs), endUs: Math.round(boundary.endUs) }
    : null;
  let head: { startUs: number; endUs: number };
  let tail: { startUs: number; endUs: number };
  if (partial) {
    // 以初判起止为中心各取最多 5 秒；区间很短时缩到中点，保证两个窗口不重叠。
    const inner = partial.endUs - partial.startUs;
    const radius = Math.min(maxRadius, Math.max(50_000, Math.floor(inner / 2)));
    const midpoint = Math.floor((partial.startUs + partial.endUs) / 2);
    head = {
      startUs: Math.max(0, partial.startUs - radius),
      endUs: Math.min(midpoint, Math.min(duration, partial.startUs + radius)),
    };
    tail = {
      startUs: Math.max(midpoint, Math.max(0, partial.endUs - radius)),
      endUs: Math.min(duration, partial.endUs + radius),
    };
  } else {
    const edge = Math.min(windowUs, Math.floor(duration / 2));
    head = { startUs: 0, endUs: edge };
    tail = { startUs: duration - edge, endUs: duration };
  }
  // 窗口内抽帧：按 50 毫秒取样，每端不超过 FRAMES_PER_EDGE，
  // 两端合计不超过一次请求上限的一半。
  const framesFor = (window: { startUs: number; endUs: number }): { frames: number; interval: number } => {
    const length = Math.max(0, window.endUs - window.startUs);
    if (length <= 0) return { frames: 0, interval: 0 };
    const frames = Math.min(
      VIDEO_BOUNDARY_REVIEW_FRAMES_PER_EDGE,
      Math.floor(VIDEO_BOUNDARY_REVIEW_MAX_FRAMES / 2),
      Math.max(1, Math.floor(length / 50_000)),
    );
    // 两端都要采到；除以 frames 会让复核漏掉末尾一个完整间隔。
    // 减 1 微秒避免采样点落到排他的窗口终点之外。
    return { frames, interval: Math.max(1, Math.floor((length - 1) / Math.max(1, frames - 1))) };
  };
  const headFrames = framesFor(head);
  const tailFrames = framesFor(tail);
  return {
    head, tail,
    headFrames: headFrames.frames, tailFrames: tailFrames.frames,
    totalFrames: headFrames.frames + tailFrames.frames,
    headIntervalUs: headFrames.interval, tailIntervalUs: tailFrames.interval,
  };
}

/** 首尾可疑迹象：只触发一次局部复核，不直接决定任何裁切。 */
const REVIEW_HEAD_SUSPICIOUS = /遮挡|门框|手部|设备|调机位|找构图|调整|等待|铺垫|未就位|没就位|镜头下移|摇镜|曝光|虚焦|晃动|起手|反向|回拉|收手|撤镜|修正构图/;
const REVIEW_TAIL_SUSPICIOUS = /cut|口令|松懈|离场|看场外|撤镜|抖动|晃动|NG|笑场|撤离|走出画面|离开画面|反向|回拉|收手|修正构图/i;

/**
 * 首尾口令/打板类词。正常台词（例如「好舒服」）不在这里，不能由单个字触发复核。
 * 这里做整词匹配：口令前后可以有标点，但不把包含「好」的普通表达当成口令。
 */
const VIDEO_BOUNDARY_COMMAND_WORDS = new Set([
  'cut', 'ok', 'action', 'ng',
  '好', '停', '可以', '过', '卡', '开始', '结束', '收', '再来', '重来', '卡了',
]);

/** 去掉标点和首尾空白，用于整词比对；不改变词中间的汉字。 */
export function normalizeVideoBoundaryCueText(text: string): string {
  return text.trim().toLowerCase()
    .replace(/^[「『"'（(\[]+/, '')
    .replace(/[」』"'）)\]！!？?。，、：:；;…\s]+$/, '');
}

/** 这个首尾词是否是口令/打板类；正常台词不算。 */
export function isVideoBoundaryCommandCue(text: string): boolean {
  const normalized = normalizeVideoBoundaryCueText(text);
  if (!normalized) return false;
  if (VIDEO_BOUNDARY_COMMAND_WORDS.has(normalized)) return true;
  // 英文打板口令偶尔带语气词，例如「cut啊」「OK！」。
  return /^(cut|ok|action|ng)(?:啊|呀|吧|了)?$/i.test(normalized);
}

/** 首尾词级线索里是否出现口令；清理事实里的 removedHead/removedTail 同样算。 */
export function videoBoundarySpeechHasCommandCue(
  speech: VideoBoundarySpeechContext | null | undefined,
): boolean {
  if (!speech) return false;
  if (speech.cues.some(cue => isVideoBoundaryCommandCue(cue.text))) return true;
  return [...speech.cleaned?.removedHead ?? [], ...speech.cleaned?.removedTail ?? []]
    .some(isVideoBoundaryCommandCue);
}

/**
 * 是否需要首尾局部复核：初判整段、首尾可疑、边界缺失/非法、全片抽帧过疏或
 * 首尾出现口令/打板类词。普通台词不触发。
 * 已经复核过的边界不重复复核；复核失败留下的 reviewed=false 会在下次显式分析时补上。
 */
export function videoBoundaryReviewNeeded(input: {
  boundary?: VideoEffectiveBoundary | null;
  durationUs?: number | null;
  frameStepUs?: number | null;
  /** 首尾窗口内的词级线索和清洗事实；只有口令类词才触发，正常台词不触发。 */
  speech?: VideoBoundarySpeechContext | null;
}): boolean {
  const boundary = input.boundary;
  if (boundary?.policy) return false;
  if (!boundary) return true;
  if (boundary.status === 'incomplete') return true;
  // 复核失败也要重试；否则 reviewed_* + 现行方法会让失败结果被当成已完成。
  if (boundary.review?.status === 'failed') return true;
  const reviewed = boundary.evidence.reviewed
    || boundary.status === 'reviewed_entire' || boundary.status === 'reviewed_partial';
  if (reviewed) {
    // 旧复核方法的结果不算现行完成；只在用户显式分析时补复核，不在读取/浏览时调用模型。
    return boundary.review?.method ? boundary.review.method !== VIDEO_BOUNDARY_REVIEW_METHOD : false;
  }
  if (boundary.status === 'model_entire') return true;
  const text = [boundary.evidence.startReason, boundary.evidence.endReason,
    ...boundary.evidence.startEvidence, ...boundary.evidence.endEvidence].join(' ');
  if (REVIEW_HEAD_SUSPICIOUS.test(text) || REVIEW_TAIL_SUSPICIOUS.test(text)) return true;
  if (videoBoundarySpeechHasCommandCue(input.speech)) return true;
  const stepUs = input.frameStepUs != null
    ? input.frameStepUs : input.durationUs ? videoActionFrameStepUs(input.durationUs) : 0;
  return stepUs >= VIDEO_BOUNDARY_REVIEW_SPARSE_STEP_US;
}

/**
 * 只抽首尾候选窗口的局部帧；不读完整视频、也不重复发送整套全片图片。
 * 首尾窗口贴到文件边缘时，额外补真实首个/最后可解码画面，并记录端点覆盖。
 */
async function extractBoundaryReviewFrames(filePath: string, windows: VideoBoundaryReviewWindows,
  durationUs: number, startUs: number, cacheDir: string, signal?: AbortSignal):
Promise<{ frames: Array<VideoBoundaryReviewFrame & { file: string }>; coverage: VideoFrameCoverage }> {
  fs.rmSync(cacheDir, { recursive: true, force: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  const collected: Array<{ timeUs: number; edge: 'head' | 'tail'; file: string; endpoint?: boolean }> = [];
  const problems: string[] = [];
  for (const edge of ['head', 'tail'] as const) {
    const window = windows[edge];
    const count = edge === 'head' ? windows.headFrames : windows.tailFrames;
    const interval = edge === 'head' ? windows.headIntervalUs : windows.tailIntervalUs;
    if (!count || window.endUs <= window.startUs || interval <= 0) continue;
    const directory = path.join(cacheDir, edge);
    fs.mkdirSync(directory, { recursive: true });
    // 在输入侧截窗口，再延长最后一张用于采样收尾。否则 fps 的最后一个
    // 输出时刻会被输出侧 -t 舍弃，漏掉真正末帧。发送数量仍由 count 限制。
    await runFfmpeg(['-ss', ((Math.round(startUs) + window.startUs) / 1_000_000).toFixed(6),
      '-t', ((window.endUs - window.startUs) / 1_000_000).toFixed(6), '-i', filePath, '-an',
      '-vf', `tpad=stop_mode=clone:stop_duration=${(interval / 1_000_000).toFixed(6)},fps=1000000/${interval}:start_time=0:round=up:eof_action=pass,scale=960:960:force_original_aspect_ratio=decrease`,
      '-frames:v', String(count), '-q:v', '4', '-y', path.join(directory, 'f%04d.jpg')],
    { timeoutMs: 180_000, signal });
    signal?.throwIfAborted();
    const names = fs.readdirSync(directory).filter(name => /^f\d{4}\.jpg$/.test(name)).sort();
    for (const [position, name] of names.entries()) {
      const file = path.join(directory, name);
      if (fs.statSync(file).size <= 0) continue;
      collected.push({ timeUs: window.startUs + position * interval, edge, file });
    }
    // 窗口贴到文件边缘时补真实端点；中间部分区间不需要文件端点。
    const touchesFileEdge = edge === 'head' ? window.startUs <= 0 : window.endUs >= Math.round(durationUs);
    if (touchesFileEdge) {
      const endpoint = await extractEndpointFrame(filePath, edge === 'head' ? 'first' : 'last',
        durationUs, startUs, cacheDir, signal, problems);
      if (endpoint) collected.push({ timeUs: endpoint.timeUs, edge, file: endpoint.file, endpoint: true });
    }
  }
  const firstEndpointAny = collected.find(frame => frame.endpoint && frame.edge === 'head') ?? null;
  const lastEndpointAny = collected.find(frame => frame.endpoint && frame.edge === 'tail') ?? null;
  // 网格时间落在真实可解码范围之外时，没有对应画面；端点图替换这些名义网格点。
  const bounded = collected.filter(frame => frame.endpoint
    || ((!firstEndpointAny || frame.timeUs >= firstEndpointAny.timeUs - 1_000)
      && (!lastEndpointAny || frame.timeUs <= lastEndpointAny.timeUs + 1_000)));
  const sorted = [...bounded].sort((left, right) => left.timeUs - right.timeUs);
  const unique: typeof sorted = [];
  for (const frame of sorted) {
    const previous = unique[unique.length - 1];
    if (previous && Math.abs(frame.timeUs - previous.timeUs) <= 1_000) {
      // 同一画面只发一次；端点记录优先保留，便于端点覆盖核对。
      if (frame.endpoint && !previous.endpoint) unique[unique.length - 1] = frame;
      continue;
    }
    unique.push(frame);
  }
  if (!unique.length) throw new Error('边界复核抽帧失败：没有抽出任何画面，请检查视频画面是否可解码');
  const frames = unique.map((frame, position) => ({ ...frame, index: position + 1 }));
  const firstEndpoint = unique.find(frame => frame.endpoint && frame.edge === 'head') ?? null;
  const lastEndpoint = unique.find(frame => frame.endpoint && frame.edge === 'tail') ?? null;
  const headTouchesFileStart = windows.head.startUs <= 0;
  const tailTouchesFileEnd = windows.tail.endUs >= Math.round(durationUs);
  const gapsFor = (edge: 'head' | 'tail'): number[] => {
    const times = unique.filter(frame => frame.edge === edge).map(frame => frame.timeUs);
    return times.slice(1).map((time, index) => time - times[index]);
  };
  const maxGapUs = Math.max(0, ...gapsFor('head'), ...gapsFor('tail'));
  const coverage: VideoFrameCoverage = {
    frameCount: frames.length,
    firstFrameUs: unique[0].timeUs,
    lastFrameUs: unique[unique.length - 1].timeUs,
    frameTimesUs: frames.map(frame => frame.timeUs),
    firstDecodableUs: firstEndpoint?.timeUs ?? null,
    lastDecodableUs: lastEndpoint?.timeUs ?? null,
    coversFirst: headTouchesFileStart && Boolean(firstEndpoint),
    coversLast: tailTouchesFileEnd && Boolean(lastEndpoint),
    stepUs: Math.max(windows.headIntervalUs, windows.tailIntervalUs),
    maxGapUs,
    problems: [...new Set(problems)],
  };
  return { frames, coverage };
}

export interface VideoBoundaryReviewInput {
  frames: readonly VideoBoundaryReviewFrame[];
  windows: VideoBoundaryReviewWindows;
  durationUs: number;
  initial: VideoEffectiveBoundary;
  speech?: VideoBoundarySpeechContext | null;
  /** 这次复核实际发出的图片时间和端点覆盖；整段结论必须有它。 */
  coverage?: VideoFrameCoverage | null;
}

/**
 * 读复核返回：confirmed/收紧写回 reviewed_*，uncertain 记为 incomplete（不兜底整段）。
 * 复核只确认或收紧；初判合法的部分区间不会被无依据扩成整段。
 */
export function readVideoBoundaryReview(raw: unknown, input: VideoBoundaryReviewInput): VideoEffectiveBoundary {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
  if (!value) throw new Error('边界复核没有返回 JSON，已保留初步边界');
  const text = (inputValue: unknown, max = 300): string =>
    typeof inputValue === 'string' ? inputValue.trim().slice(0, max) : '';
  const list = (inputValue: unknown): string[] => Array.isArray(inputValue)
    ? inputValue.filter((item): item is string => typeof item === 'string').map(item => item.trim()).filter(Boolean).slice(0, 8)
    : [];
  const kind = value.kind;
  if (kind !== 'entire' && kind !== 'partial' && kind !== 'uncertain') {
    throw new Error(`边界复核返回的 kind 非法：${text(kind, 40) || '（缺失）'}，已保留初步边界`);
  }
  const cueCount = input.speech?.cues.length ?? 0;
  // 只有模型明确返回 audioUsed=true 才记为使用声音证据；缺失或非 true 一律 false。
  const audioUsed = cueCount > 0 && value.audioUsed === true;
  const startEvidence = list(value.startEvidence);
  const endEvidence = list(value.endEvidence);
  const reviewEvidence = {
    startReason: text(value.startReason) || input.initial.evidence.startReason,
    endReason: text(value.endReason) || input.initial.evidence.endReason,
    startEvidence: startEvidence.length ? startEvidence : input.initial.evidence.startEvidence,
    endEvidence: endEvidence.length ? endEvidence : input.initial.evidence.endEvidence,
  };
  const before = { status: input.initial.status, startUs: input.initial.startUs, endUs: input.initial.endUs };
  const review = (status: VideoBoundaryReviewRecord['status'], after: VideoBoundaryReviewRecord['after'],
    corrections: string[]): VideoBoundaryReviewRecord => ({
    method: VIDEO_BOUNDARY_REVIEW_METHOD, status, kind, reason: text(value.reason), evidence: reviewEvidence,
    audio: { used: audioUsed, cueCount }, before, after, raw: value,
    ...(corrections.length ? { corrections } : {}),
  });
  if (kind === 'uncertain') {
    return {
      status: 'incomplete', startUs: null, endUs: null,
      evidence: { ...reviewEvidence, usedAudioEvidence: audioUsed, reviewed: false },
      raw: input.initial.raw,
      corrections: [...input.initial.corrections, '复核无法确定正片边界（kind=uncertain）'],
      review: review('uncertain', { status: 'incomplete', startUs: null, endUs: null },
        ['复核无法确定正片边界（kind=uncertain）']),
    };
  }
  const initialPartial = input.initial.startUs !== null && input.initial.endUs !== null
    && (input.initial.status === 'partial' || input.initial.status === 'reviewed_partial');
  const coverageProblems = videoFrameCoverageProblems(input.coverage, input.frames, input.durationUs);
  const incompleteReview = (reasons: string[]): VideoEffectiveBoundary => ({
    status: 'incomplete', startUs: null, endUs: null,
    evidence: { ...reviewEvidence, usedAudioEvidence: audioUsed, reviewed: false },
    raw: input.initial.raw,
    corrections: [...input.initial.corrections, ...reasons],
    review: review('reviewed', { status: 'incomplete', startUs: null, endUs: null }, reasons),
  });
  // 帧号无法对应原片时，任何换算都不可信；整段和部分区间都要保持未完成。
  if (coverageProblems.length) return incompleteReview(coverageProblems);
  const corrections: string[] = [];
  let status: VideoEffectiveBoundaryStatus;
  let startUs: number;
  let endUs: number;
  if (kind === 'entire') {
    if (initialPartial) {
      // 复核倾向整段也不能把合法部分区间扩大；只确认原区间。
      status = 'reviewed_partial';
      startUs = input.initial.startUs!;
      endUs = input.initial.endUs!;
      corrections.push('复核倾向整段，但合法部分区间只确认不扩大');
    } else {
      // 整段有效必须实际覆盖文件首个和最后可解码画面；缺端点不能扩到 durationUs。
      const endpointReasons: string[] = [];
      if (!input.coverage?.coversFirst) endpointReasons.push('复核返回整段，但没有实际观察到首个可解码画面');
      if (!input.coverage?.coversLast) endpointReasons.push('复核返回整段，但没有实际观察到最后可解码画面');
      if (endpointReasons.length) {
        endpointReasons.push('端点覆盖不足，整段结论按未完成处理');
        return incompleteReview(endpointReasons);
      }
      status = 'reviewed_entire';
      startUs = 0;
      endUs = input.durationUs;
    }
  } else {
    const frameAt = (index: unknown): VideoBoundaryReviewFrame | null => {
      const number = Number(index);
      return Number.isInteger(number) && number >= 1 && number <= input.frames.length
        ? input.frames[number - 1] : null;
    };
    const startFrame = frameAt(value.startFrame);
    const endFrame = frameAt(value.endFrame);
    if (!startFrame || !endFrame) {
      throw new Error('边界复核返回的起止帧号无效，已保留初步边界');
    }
    const reviewedStart = startFrame.timeUs;
    // 终点只和同一首尾窗口里的下一张图取中点；跨窗口的下一张隔着未观察区，
    // 不能拿来当“下一张已观察帧”，否则会把几秒未看过的画面并入有效片段。
    const nextFrame = input.frames[endFrame.index] ?? null;
    const sameEdgeNext = nextFrame?.edge === endFrame.edge ? nextFrame : null;
    // 有同窗口下一张才取中点；没有下一张就停在最后一张实际观察画面，
    // 不把半格间隔伸进未观察区。只有真实看到文件末尾才允许 durationUs。
    const reviewedEnd = sameEdgeNext
      ? Math.min(input.durationUs, Math.round((endFrame.timeUs + sameEdgeNext.timeUs) / 2))
      : endFrame.edge === 'tail' && input.coverage?.coversLast
        ? input.durationUs
        : endFrame.timeUs;
    if (reviewedEnd <= reviewedStart) throw new Error('边界复核返回的区间没有长度，已保留初步边界');
    startUs = reviewedStart;
    endUs = reviewedEnd;
    if (initialPartial) {
      const clampedStart = Math.max(input.initial.startUs!, startUs);
      const clampedEnd = Math.min(input.initial.endUs!, endUs);
      if (clampedEnd <= clampedStart) throw new Error('边界复核收紧后没有有效长度，已保留初步边界');
      if (clampedStart !== startUs || clampedEnd !== endUs) corrections.push('复核区间按初判区间收紧，不扩大合法部分区间');
      startUs = clampedStart;
      endUs = clampedEnd;
    }
    status = 'reviewed_partial';
  }
  return {
    status, startUs: Math.round(startUs), endUs: Math.round(endUs),
    evidence: { ...reviewEvidence, usedAudioEvidence: audioUsed, reviewed: true },
    raw: input.initial.raw,
    corrections: [...input.initial.corrections, ...corrections],
    review: review('reviewed', { status, startUs: Math.round(startUs), endUs: Math.round(endUs) }, corrections),
  };
}

/** 复核失败但初步边界成功：保留初判区间并明确标记未复核。 */
export function markVideoBoundaryReviewFailed(boundary: VideoEffectiveBoundary, message: string,
  speech?: VideoBoundarySpeechContext | null): VideoEffectiveBoundary {
  const detail = message.trim().slice(0, 300) || '边界复核失败';
  return {
    ...boundary,
    evidence: { ...boundary.evidence, reviewed: false },
    review: {
      method: VIDEO_BOUNDARY_REVIEW_METHOD, status: 'failed', kind: null, reason: '',
      evidence: {
        startReason: boundary.evidence.startReason, endReason: boundary.evidence.endReason,
        startEvidence: boundary.evidence.startEvidence, endEvidence: boundary.evidence.endEvidence,
      },
      audio: { used: false, cueCount: speech?.cues.length ?? 0 },
      before: { status: boundary.status, startUs: boundary.startUs, endUs: boundary.endUs },
      after: null, message: detail,
    },
  };
}

/**
 * 首尾局部复核入口：只抽开头/结尾候选窗口的图片，附词级线索和绝对时间，调用同一个视觉模型。
 * 初判是合法部分区间时窗口围绕初判起止，不再固定看文件首尾。
 * 返回已更新的 boundary（reviewed_* / incomplete）并记录图片数量和时间范围。
 */
export async function reviewVideoBoundaryWithVision(input: {
  filePath: string;
  cacheDir: string;
  signal?: AbortSignal;
  durationUs: number;
  boundary: VideoEffectiveBoundary;
  speech?: VideoBoundarySpeechContext | null;
  /** 同一素材全片初判的抽帧间隔；局部复核不能比它更疏。 */
  frameStepUs?: number | null;
  /** 视频流起点；与全片观察使用同一个值，才能把绝对时间换算回 0 起。 */
  startUs?: number | null;
  sourceName?: string | null;
  logicalCode?: string | null;
  materialFields?: Record<string, string>;
  provider: { id: string; model: string };
  complete: (call: {
    systemPrompt: string; userPrompt: string;
    images: Array<{ mimeType: string; imageBase64: string; label: string }>;
  }) => Promise<unknown>;
}): Promise<VideoEffectiveBoundary> {
  input.signal?.throwIfAborted();
  const durationUs = Math.round(input.durationUs);
  if (!(durationUs > 0)) throw new Error('边界复核需要有效的素材时长');
  const windows = videoBoundaryReviewWindows(durationUs, input.boundary, input.frameStepUs);
  const extracted = await withMediaLane('analysis', () => extractBoundaryReviewFrames(input.filePath, windows, durationUs,
    Math.round(input.startUs ?? 0), input.cacheDir, input.signal), input.signal);
  const frames: VideoBoundaryReviewFrame[] = extracted.frames.map(({ index, timeUs, edge }) => ({ index, timeUs, edge }));
  const images = extracted.frames.map(frame => ({
    mimeType: 'image/jpeg',
    imageBase64: fs.readFileSync(frame.file).toString('base64'),
    label: videoBoundaryReviewFrameLabel(frame),
  }));
  const raw = await input.complete({
    systemPrompt: VIDEO_BOUNDARY_REVIEW_SYSTEM_PROMPT,
    userPrompt: buildVideoBoundaryReviewPrompt({
      sourceName: input.sourceName ?? null, logicalCode: input.logicalCode, materialFields: input.materialFields,
      durationUs, boundary: input.boundary, frames,
      headWindowUs: { ...windows.head, intervalUs: windows.headIntervalUs },
      tailWindowUs: { ...windows.tail, intervalUs: windows.tailIntervalUs },
      speech: input.speech ?? null,
    }),
    images,
  });
  input.signal?.throwIfAborted();
  const boundary = readVideoBoundaryReview(raw, { frames, windows, durationUs, initial: input.boundary,
    speech: input.speech, coverage: extracted.coverage });
  return {
    ...boundary,
    review: boundary.review ? {
      ...boundary.review,
      request: {
        images: images.length,
        headWindowUs: [windows.head.startUs, windows.head.endUs],
        tailWindowUs: [windows.tail.startUs, windows.tail.endUs],
        frameTimesUs: frames.map(frame => frame.timeUs),
        coverage: extracted.coverage,
        providerId: input.provider.id, model: input.provider.model,
      },
    } : boundary.review,
  };
}

interface ExtractedFrame { timeUs: number; file: string; endpoint?: 'first' | 'last' }

/** 抽出首个或最后可解码画面；-copyts 给出绝对时间，减去视频流起点后是 0 起时间。 */
async function extractEndpointFrame(filePath: string, edge: 'first' | 'last', durationUs: number,
  startUs: number, cacheDir: string, signal?: AbortSignal,
  problems: string[] = []): Promise<ExtractedFrame | null> {
  const directory = path.join(cacheDir, `endpoint-${edge}`);
  fs.rmSync(directory, { recursive: true, force: true });
  fs.mkdirSync(directory, { recursive: true });
  let stderr = '';
  const filters = 'scale=960:960:force_original_aspect_ratio=decrease,showinfo';
  const output = path.join(directory, 'f%04d.jpg');
  // 结尾从视频流末尾前 1 秒解码到 EOF，取最后一张。不能用 -sseof：它按容器
  // 末尾定位，音轨比画面长时会落到没有画面的位置；1 秒余量也照顾低帧率素材。
  const seekUs = Math.max(0, Math.round(startUs) + Math.round(durationUs) - 1_000_000);
  const args = edge === 'first'
    ? ['-copyts', '-i', filePath, '-an', '-vf', filters, '-frames:v', '1', '-q:v', '4', '-y', output]
    : ['-ss', (seekUs / 1_000_000).toFixed(6),
      '-copyts', '-i', filePath, '-an', '-vf', filters, '-frames:v', '120', '-q:v', '4', '-y', output];
  try {
    await runFfmpeg(args, { timeoutMs: 60_000, signal,
      onStderrChunk: text => { stderr = (stderr + text).slice(-200_000); } });
  } catch (error) {
    if (signal?.aborted || processLifecycle.shuttingDown) throw error;
    const message = error instanceof Error ? error.message : String(error);
    problems.push(`${edge === 'first' ? '首帧' : '末帧'}探测失败：${message.slice(0, 200)}`);
    return null;
  }
  signal?.throwIfAborted();
  const names = fs.readdirSync(directory).filter(name => /^f\d{4}\.jpg$/.test(name)).sort();
  const times = showinfoFrameTimes(stderr);
  if (!names.length) {
    problems.push(`${edge === 'first' ? '首帧' : '末帧'}探测没有抽出画面`);
    return null;
  }
  const position = edge === 'first' ? 0 : names.length - 1;
  const rawTime = times[position] ?? times[times.length - 1];
  if (rawTime === undefined) {
    problems.push(`${edge === 'first' ? '首帧' : '末帧'}探测没有时间戳`);
    return null;
  }
  const file = path.join(directory, names[position]);
  if (fs.statSync(file).size <= 0) {
    problems.push(`${edge === 'first' ? '首帧' : '末帧'}探测图片为空`);
    return null;
  }
  return { timeUs: Math.max(0, rawTime - Math.round(startUs)), file, endpoint: edge };
}

function uniqueEndpoints(frames: ExtractedFrame[]): ExtractedFrame[] {
  const sorted = [...frames].sort((left, right) => left.timeUs - right.timeUs);
  const unique: ExtractedFrame[] = [];
  for (const frame of sorted) {
    // 同一画面不重复发给模型；1 毫秒内的重复直接丢掉。
    if (unique.length && Math.abs(frame.timeUs - unique[unique.length - 1].timeUs) <= 1_000) {
      if (frame.endpoint && !unique[unique.length - 1].endpoint) unique[unique.length - 1] = frame;
      continue;
    }
    unique.push(frame);
  }
  return unique;
}

function buildFrameCoverage(frames: readonly VideoActionFrame[], stepUs: number,
  firstDecodableUs: number | null, lastDecodableUs: number | null, problems: string[]): VideoFrameCoverage {
  const firstFrameUs = frames[0]?.timeUs ?? 0;
  const lastFrameUs = frames[frames.length - 1]?.timeUs ?? 0;
  const maxGapUs = frames.reduce((max, frame, index) =>
    index ? Math.max(max, frame.timeUs - frames[index - 1].timeUs) : max, 0);
  const gaps = [...problems];
  if (maxGapUs > stepUs + Math.max(20_000, Math.round(stepUs * 0.1))) {
    gaps.push(`抽帧间隔过疏：相邻图片最大间隔 ${(maxGapUs / 1_000_000).toFixed(2)} 秒，超过每 ${(stepUs / 1_000_000).toFixed(2)} 秒一张`);
  }
  return {
    frameCount: frames.length,
    firstFrameUs,
    lastFrameUs,
    frameTimesUs: frames.map(frame => frame.timeUs),
    firstDecodableUs,
    lastDecodableUs,
    coversFirst: firstDecodableUs !== null && Math.abs(firstFrameUs - firstDecodableUs) <= VIDEO_FRAME_ENDPOINT_TOLERANCE_US,
    coversLast: lastDecodableUs !== null && Math.abs(lastFrameUs - lastDecodableUs) <= VIDEO_FRAME_ENDPOINT_TOLERANCE_US,
    stepUs,
    maxGapUs,
    problems: [...new Set(gaps)],
  };
}

/**
 * 整段素材按固定间隔抽帧，并补首个/最后一个真实可解码画面。
 * 返回实际图片时间和端点覆盖；旧目录里的图片不能冒充这次抽出的帧。
 */
async function extractActionFrames(filePath: string, durationUs: number, stepUs: number, startUs: number,
  cacheDir: string, signal?: AbortSignal):
Promise<{ frames: Array<VideoActionFrame & { file: string }>; coverage: VideoFrameCoverage }> {
  fs.rmSync(cacheDir, { recursive: true, force: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  const gridDir = path.join(cacheDir, 'grid');
  fs.mkdirSync(gridDir, { recursive: true });
  let stderr = '';
  // eof_action=pass：只有一帧的短片也要留下这一帧，默认会被 fps 丢掉。
  // 网格留出 2 张给真实首末端点，避免 51 张触发裁剪后出现假“间隔过疏”。
  await runFfmpeg(['-copyts', '-i', filePath, '-an', '-vf',
    `fps=1000000/${stepUs}:eof_action=pass,scale=960:960:force_original_aspect_ratio=decrease,showinfo`,
    '-frames:v', String(VIDEO_ACTION_MAX_FRAMES - 2), '-q:v', '4', '-y', path.join(gridDir, 'f%04d.jpg')],
  { timeoutMs: 180_000, signal, onStderrChunk: text => { stderr = (stderr + text).slice(-200_000); } });
  signal?.throwIfAborted();
  const names = fs.readdirSync(gridDir).filter(name => /^f\d{4}\.jpg$/.test(name)).sort();
  const rawTimes = showinfoFrameTimes(stderr);
  const parsedTimes = rawTimes.map(timeUs => Math.max(0, timeUs - Math.round(startUs)));
  const problems: string[] = [];
  if (frameTimeCountMismatch(names.length, parsedTimes.length)) {
    problems.push(`全片抽帧时间戳 ${parsedTimes.length} 个与图片 ${names.length} 张不一致`);
  }
  const grid: ExtractedFrame[] = names.map((name, position) => ({
    // 时间戳缺失时退回名义网格，但覆盖记录会保留不一致警告，整段结论不能成立。
    timeUs: parsedTimes[position] ?? position * stepUs,
    file: path.join(gridDir, name),
  })).filter(frame => fs.statSync(frame.file).size > 0);
  const first = await extractEndpointFrame(filePath, 'first', durationUs, startUs, cacheDir, signal, problems);
  const last = await extractEndpointFrame(filePath, 'last', durationUs, startUs, cacheDir, signal, problems);
  // 网格时间落在真实可解码范围之外时，没有对应画面；端点图替换这些名义网格点。
  const boundedGrid = grid.filter(frame =>
    (!first || frame.timeUs >= first.timeUs - 1_000) && (!last || frame.timeUs <= last.timeUs + 1_000));
  let merged = uniqueEndpoints([...boundedGrid, ...(first ? [first] : []), ...(last ? [last] : [])]);
  // 端点优先：超过 50 张时丢掉紧挨末端点之前的那张网格图，保留真实结尾。
  while (merged.length > VIDEO_ACTION_MAX_FRAMES) {
    const endpointPosition = merged.findIndex(frame => frame.endpoint === 'last');
    if (endpointPosition > 0) merged.splice(endpointPosition - 1, 1);
    else merged = merged.slice(0, VIDEO_ACTION_MAX_FRAMES);
  }
  const frames = merged.map((frame, position) => ({ timeUs: frame.timeUs, file: frame.file, index: position + 1 }));
  if (!frames.length) throw new Error('素材画面抽取失败：没有抽出任何画面，请检查视频画面是否可解码');
  const coverage = buildFrameCoverage(frames, stepUs,
    first?.timeUs ?? null, last?.timeUs ?? null, problems);
  return { frames, coverage };
}

type CompleteVisualJson = typeof import('../../script-providers/index.ts').completeJson;

export async function analyzeVideoWithVision(input: {
  filePath: string;
  videoJobId: string;
  providerId: string;
  model?: string;
  cacheDir: string;
  signal?: AbortSignal;
  /** 原始文件名、编号和素材表关键字段：写着这段素材想拍什么。 */
  sourceName?: string | null;
  logicalCode?: string | null;
  materialFields?: Record<string, string>;
  combinedBoundary?: boolean;
  dynamicGrid?: boolean;
  /** opt-in：向画面模型额外请求版本化动作/状态事实列表。 */
  actionEvidence?: boolean;
  /** 所选模型的图片容量；不给就按宫格路径的保守默认校验。 */
  imageCapacity?: Partial<MaterialGridCapacity>;
  /** 卖点库只是可选参考：素材分析发生在导入详情页之前，默认不传。 */
  sellingPointLibrary?: readonly string[];
  /**
   * 工单 03 方案 C 定向首轮：带已核验卖点库的可见要求，只发 ≤10 张按真实视频流首尾均匀取到的独立分图。
   * 给到就走独立分图路径（默认不用宫格），一次请求同时返回基础观察与逐项画面证据。
   */
  sellingPointVision?: SellingPointVisionRequest;
}, runtime: { complete?: CompleteVisualJson; assertCurrent?: () => Promise<void> } = {}): Promise<VideoContentAnalysis> {
  input.signal?.throwIfAborted();
  const sellingPointVision = input.sellingPointVision;
  if (sellingPointVision) return analyzeVideoWithSellingPointVision({ ...input, sellingPointVision }, runtime);
  const grid = input.dynamicGrid
    ? await prepareMaterialVisionGrid(input, { includeDenseTail: input.combinedBoundary, capacity: input.imageCapacity })
    : null;
  const denseTail = grid?.denseTail;
  const extracted = grid ? null : await withMediaLane('analysis', async () => {
    const { durationUs, startUs } = await probeVideoStreamTiming(input.filePath, { signal: input.signal });
    const stepUs = videoActionFrameStepUs(durationUs);
    const capture = await extractActionFrames(input.filePath, durationUs, stepUs, startUs, input.cacheDir, input.signal);
    return { ...capture, durationUs, stepUs, startUs };
  }, input.signal);
  const durationUs = grid?.timing.durationUs ?? extracted!.durationUs;
  const startUs = grid?.timing.sourceStartUs ?? extracted!.startUs;
  const stepUs = grid ? grid.frames.reduce((max, frame, index) => index
    ? Math.max(max, frame.timeUs - grid.frames[index - 1].timeUs) : max, 1) : extracted!.stepUs;
  const frames: VideoActionFrame[] = grid?.frames ?? extracted!.frames.map(({ index, timeUs }) => ({ index, timeUs }));
  const coverage = grid ? buildFrameCoverage(frames, stepUs, 0, grid.timing.lastFrameSourcePtsUs - startUs, []) : extracted!.coverage;
  const images = grid ? [
    { mimeType: 'image/jpeg', imageBase64: grid.jpeg.toString('base64'), label: '全片画面宫格' },
    ...(denseTail ? [{ mimeType: 'image/jpeg', imageBase64: denseTail.jpeg.toString('base64'), label: '末秒密集取证宫格' }] : []),
  ]
    : extracted!.frames.map(frame => ({ mimeType: 'image/jpeg', imageBase64: fs.readFileSync(frame.file).toString('base64'),
      label: videoActionFrameLabel(frame) }));
  const complete = runtime.complete ?? (await import('../../script-providers/index.ts')).completeJson;
  const provider = { providerId: input.providerId, ...(input.model ? { model: input.model } : {}), signal: input.signal };
  const raw = await complete<RawAnalysis>({
    ...provider,
    systemPrompt: grid ? VIDEO_GRID_ANALYSIS_SYSTEM_PROMPT : VIDEO_ANALYSIS_SYSTEM_PROMPT,
    userPrompt: buildVideoAnalysisPrompt({ sourceName: input.sourceName ?? null, logicalCode: input.logicalCode,
      materialFields: input.materialFields, durationUs, frames, stepUs, combinedBoundary: input.combinedBoundary,
      gridColumns: grid?.columns, denseTail: denseTail ?? undefined,
      sellingPointLibrary: input.sellingPointLibrary, actionEvidence: input.actionEvidence }),
    temperature: 0.2,
    images,
    ...(grid ? { preserveImageBytes: true } : {}),
  });
  let action = readVideoActionMarks(raw.action, frames, durationUs, stepUs, Boolean(grid));
  const observation = raw.action as Record<string, unknown> | undefined;
  if (grid && observation?.needsPreciseTiming === true && observation.seen === true && observation.kind === 'discrete') {
    action = { ...action, doneUs: null, localRefinement: { startFramesUs: [], doneFramesUs: [], status: 'needs_evidence' } };
    const startFrame = frames.find(frame => frame.index === observation.startFrame);
    const doneFrame = frames.find(frame => frame.index === observation.doneFrame);
    if (startFrame && doneFrame && startFrame.index <= doneFrame.index) {
      try {
        const source = await withMediaLane('analysis', () => prepareLunaVideo(input), input.signal);
        const start = materialActionWindow(source.frames, frames, startFrame.index);
        const done = materialActionWindow(source.frames, frames, doneFrame.index);
        const evidence = { startFramesUs: start.map(frame => frame.timeUs), doneFramesUs: done.map(frame => frame.timeUs) };
        action.localRefinement = { ...evidence, status: 'needs_evidence' };
        if (!start.length || !done.length || source.source.size !== grid.identity.size
          || source.source.mtimeMs !== grid.identity.mtimeMs || source.timing.sourceStartUs !== startUs) {
          throw new Error('动作窗口缺少和首次抽帧一致的原片时间');
        }
        const [first, second] = await withMediaLane('analysis',
          () => prepareMaterialActionGrids(input, source, [start, done]), input.signal);
        await runtime.assertCurrent?.();
        const marks = await complete<{ startFrame?: number; doneFrame?: number }>({ ...provider,
          systemPrompt: '根据实拍画面定位动作，资料文字仅作参考。严格返回 JSON。',
          userPrompt: '两张局部宫格都从左到右逐行读，F 编号分别从 1 开始。动作参考：'
            + JSON.stringify(action.description.slice(0, 280)) + '。第一张找动作刚开始的一格，第二张找动作刚完成的一格。'
            + '看不清填 null，只返回 {"startFrame":null,"doneFrame":null}，不用给有效片段入点或出点。',
          temperature: 0.2, preserveImageBytes: true,
          images: [{ mimeType: 'image/jpeg', label: '动作开始', imageBase64: first.jpeg.toString('base64') },
            { mimeType: 'image/jpeg', label: '动作完成', imageBase64: second.jpeg.toString('base64') }],
        });
        const refinedStartUs = first.frames.find(frame => frame.index === marks?.startFrame)?.timeUs;
        const refinedDoneUs = second.frames.find(frame => frame.index === marks?.doneFrame)?.timeUs;
        if (refinedStartUs !== undefined && refinedDoneUs !== undefined
          && refinedStartUs <= refinedDoneUs && refinedDoneUs < action.endUs) {
          const gaps = (times: number[]) => times.slice(1).map((timeUs, index) => timeUs - times[index]);
          action = { ...action, startUs: refinedStartUs, doneUs: refinedDoneUs,
            stepUs: Math.max(...gaps(evidence.startFramesUs), ...gaps(evidence.doneFramesUs)),
            localRefinement: { ...evidence, status: 'complete' } };
        }
      } catch { input.signal?.throwIfAborted(); }
    }
  }
  // 联合判断单独保存为证据，由绑定级决策合并现场口令、原声和人工设定。
  const boundary = resolveAutomaticVideoBoundary({ durationUs });
  const summary = typeof raw.summary === 'string' ? raw.summary.trim() : '';
  const semanticTags = strings(raw.semanticTags);
  const coverFrameTimesUs = (Array.isArray(raw.coverFrames) ? raw.coverFrames : []).map(Number)
    .filter(index => Number.isInteger(index) && index >= 1 && index <= frames.length).map(index => frames[index - 1].timeUs);
  const speechObservation = readVideoSpeechObservation(raw.speech);
  const actionEvidence = raw.actions === undefined ? undefined : readVideoActionFactsFromResponse(raw.actions, frames, durationUs,
    input.model ? { providerId: input.providerId, model: input.model } : undefined);
  const combinedBoundary = input.combinedBoundary ? readVideoCombinedBoundary(raw.effectiveRange, frames, durationUs, coverage) : undefined;
  const tailObservation: InlineFormalTailObservation | undefined = denseTail && combinedBoundary?.continuous === true
    && combinedBoundary.end.certainty === 'clear' && combinedBoundary.end.timeUs === durationUs ? {
      method: INLINE_FORMAL_TAIL_METHOD, videoStartUs: startUs, durationUs,
      frames: denseTail.frames.map(({ frameId, timeUs }) => ({ frameId, timeUs })), response: raw.finalSecond,
    } : undefined;
  return {
    method: VIDEO_BOUNDARY_ANALYSIS_METHOD,
    ...(grid ? { imageLayout: MATERIAL_VISION_GRID_METHOD } : {}),
    ...(grid ? { imageReports: grid.images } : {}),
    ...(grid?.steady ? { steadyEdges: grid.steady } : {}),
    durationUs,
    frameStepUs: stepUs,
    videoStartUs: startUs,
    frameCoverage: coverage,
    ...(combinedBoundary ? { combinedBoundary } : {}),
    ...(readInlineFormalTail(tailObservation, startUs, durationUs) ? { inlineFormalTail: tailObservation } : {}),
    summary,
    sellingPoints: strings(raw.sellingPoints),
    semanticTags,
    // 视觉响应不决定区间；声音完成后再按口令更新默认边界。
    usableRanges: videoEffectiveUsableRanges(boundary),
    qualityIssues: strings(raw.qualityIssues),
    coverFrameTimesUs,
    scenes: [{ startUs: 0, endUs: durationUs, description: action.description || summary, labels: semanticTags, qualityScore: 1 }],
    action,
    ...(actionEvidence ? { actionEvidence } : {}),
    boundary,
    speechObservation,
    ...('folders' in raw ? { folders: raw.folders, foldersMethod: FORMULA_MATERIAL_FOLDER_METHOD } : {}),
  };
}

/**
 * 方案 C 定向首轮（工单 03）：真实视频流首帧到末帧均匀取 ≤10 张不同时间的独立分图，
 * 一次视觉请求同时拿基础观察（summary/sellingPoints/qualityIssues/coverFrames/action/actions/
 * speech/folders/初判有效片段）和逐项卖点证据；不发送宫格、不为边界重发小图，精确动作/边界
 * 仍由后续既有局部/端点复核按需处理。时间留在输入视频流（代理）基准，随后由 originalObservation
 * 经 analysisClock 映射回原片；去重/不足 10 张不重复由采样器与抽帧器保证。
 */
async function analyzeVideoWithSellingPointVision(input: {
  filePath: string;
  videoJobId: string;
  providerId: string;
  model?: string;
  cacheDir: string;
  signal?: AbortSignal;
  sourceName?: string | null;
  logicalCode?: string | null;
  materialFields?: Record<string, string>;
  combinedBoundary?: boolean;
  dynamicGrid?: boolean;
  actionEvidence?: boolean;
  imageCapacity?: Partial<MaterialGridCapacity>;
  sellingPointLibrary?: readonly string[];
  sellingPointVision: SellingPointVisionRequest;
}, runtime: { complete?: CompleteVisualJson; assertCurrent?: () => Promise<void> } = {}): Promise<VideoContentAnalysis> {
  const request = input.sellingPointVision;
  const sampled = await prepareMaterialIndependentFrames(input, {
    count: MATERIAL_SELLING_POINT_SAMPLE_COUNT, capacity: input.imageCapacity,
  });
  input.signal?.throwIfAborted();
  const durationUs = sampled.timing.durationUs;
  const startUs = sampled.timing.sourceStartUs;
  const frames: VideoActionFrame[] = sampled.frames.map(frame => ({ index: frame.index, timeUs: frame.timeUs }));
  const gaps = frames.slice(1).map((frame, index) => frame.timeUs - frames[index]!.timeUs);
  const stepUs = gaps.length ? Math.max(...gaps) : 0;
  const coverage: VideoFrameCoverage = {
    frameCount: frames.length,
    firstFrameUs: frames[0]?.timeUs ?? 0,
    lastFrameUs: frames[frames.length - 1]?.timeUs ?? 0,
    frameTimesUs: frames.map(frame => frame.timeUs),
    firstDecodableUs: sampled.firstFrameTimeUs,
    lastDecodableUs: sampled.lastFrameTimeUs,
    coversFirst: Boolean(frames.length) && Math.abs(frames[0]!.timeUs - sampled.firstFrameTimeUs) <= 1_000,
    coversLast: Boolean(frames.length) && Math.abs(frames[frames.length - 1]!.timeUs - sampled.lastFrameTimeUs) <= 1_000,
    stepUs,
    maxGapUs: stepUs,
    problems: [],
  };
  const images = sampled.images.map(image => ({
    mimeType: 'image/jpeg' as const, imageBase64: image.imageBase64, label: image.label,
  }));
  const complete = runtime.complete ?? (await import('../../script-providers/index.ts')).completeJson;
  const provider = { providerId: input.providerId, ...(input.model ? { model: input.model } : {}), signal: input.signal };
  const raw = await complete<RawAnalysis>({
    ...provider,
    systemPrompt: VIDEO_SELLING_POINT_ANALYSIS_SYSTEM_PROMPT,
    userPrompt: buildVideoAnalysisPrompt({
      sourceName: input.sourceName ?? null, logicalCode: input.logicalCode,
      materialFields: input.materialFields, durationUs, frames, stepUs,
      combinedBoundary: input.combinedBoundary,
      sellingPointLibrary: input.sellingPointLibrary,
      sellingPointVision: request.context,
      actionEvidence: input.actionEvidence,
    }),
    temperature: 0.2,
    images,
  });
  input.signal?.throwIfAborted();
  const action = readVideoActionMarks(raw.action, frames, durationUs, stepUs, false);
  const boundary = resolveAutomaticVideoBoundary({ durationUs });
  const summary = typeof raw.summary === 'string' ? raw.summary.trim() : '';
  const semanticTags = strings(raw.semanticTags);
  const coverFrameTimesUs = (Array.isArray(raw.coverFrames) ? raw.coverFrames : []).map(Number)
    .filter(index => Number.isInteger(index) && index >= 1 && index <= frames.length)
    .map(index => frames[index - 1]!.timeUs);
  const speechObservation = readVideoSpeechObservation(raw.speech);
  const actionEvidence = raw.actions === undefined ? undefined
    : readVideoActionFactsFromResponse(raw.actions, frames, durationUs,
      input.model ? { providerId: input.providerId, model: input.model } : undefined);
  const combinedBoundary = input.combinedBoundary
    ? readVideoCombinedBoundary(raw.effectiveRange, frames, durationUs, coverage) : undefined;
  const sellingPointEvidence = normalizeSellingPointVisionEvidence(raw.sellingPointEvidence, {
    request, frames: frames.map(frame => ({ index: frame.index, timeUs: frame.timeUs })),
  });
  return {
    method: VIDEO_BOUNDARY_ANALYSIS_METHOD,
    durationUs,
    frameStepUs: stepUs,
    videoStartUs: startUs,
    frameCoverage: coverage,
    ...(combinedBoundary ? { combinedBoundary } : {}),
    summary,
    sellingPoints: strings(raw.sellingPoints),
    semanticTags,
    usableRanges: videoEffectiveUsableRanges(boundary),
    qualityIssues: strings(raw.qualityIssues),
    coverFrameTimesUs,
    scenes: [{ startUs: 0, endUs: durationUs, description: action.description || summary,
      labels: semanticTags, qualityScore: 1 }],
    action,
    ...(actionEvidence ? { actionEvidence } : {}),
    boundary,
    speechObservation,
    ...('folders' in raw ? { folders: raw.folders, foldersMethod: FORMULA_MATERIAL_FOLDER_METHOD } : {}),
    sellingPointEvidence: {
      version: MATERIAL_SELLING_POINT_EVIDENCE_SET_VERSION,
      entries: [sellingPointEvidence],
    },
  };
}

export interface VideoFolderClassification {
  folders?: unknown;
  reason?: unknown;
}

/** 有观察缓存时只发文字补归类；不发图、不读媒体文件。 */
export async function classifyVideoMaterialFolders(input: {
  providerId: string;
  model?: string;
  signal?: AbortSignal;
  sourceName?: string | null;
  logicalCode?: string | null;
  materialFields?: Record<string, string>;
  summary: string;
  scenes: readonly string[];
  sellingPoints: readonly string[];
  semanticTags: readonly string[];
  actionDescription?: string | null;
  speechText?: string | null;
}): Promise<VideoFolderClassification> {
  input.signal?.throwIfAborted();
  const { completeJson } = await import('../../script-providers/index.ts');
  return completeJson<VideoFolderClassification>({
    providerId: input.providerId,
    ...(input.model ? { model: input.model } : {}),
    systemPrompt: VIDEO_FOLDER_CLASSIFICATION_SYSTEM_PROMPT,
    userPrompt: buildVideoFolderClassificationPrompt({ ...input, sourceName: input.sourceName ?? null }),
    temperature: 0.1,
    signal: input.signal,
  });
}

export interface VideoContentModel {
  id: string; name: string; model: string;
  /** 供应商运行方式：进入定向证据绑定指纹，换运行方式不沿用旧证据。 */
  executionScope?: string;
  /** 显式配置指纹（可选）；模型容量/提示词版本/采样规格也由指纹函数统一纳入。 */
  visionConfigFingerprint?: string;
  /** 该模型本次可用的宫格图片容量；由供应商声明或保守兜底决定。 */
  imageCapacity?: MaterialGridCapacity;
  analyze(input: { filePath: string; assetId: string; cacheDir: string; signal: AbortSignal;
    sourceName?: string | null; logicalCode?: string | null; materialFields?: Record<string, string>;
    combinedBoundary?: boolean; dynamicGrid?: boolean; actionEvidence?: boolean;
    /** 工单 03：带已核验卖点可见要求的定向首轮请求（独立分图 + 逐项证据）。 */
    sellingPointVision?: SellingPointVisionRequest }): Promise<VideoContentAnalysis>;
  /** 已有观察缓存补归类；不需要重新抽帧或上传媒体。 */
  classify?(input: { signal: AbortSignal; sourceName?: string | null; logicalCode?: string | null;
    materialFields?: Record<string, string>; summary: string; scenes: readonly string[];
    sellingPoints: readonly string[]; semanticTags: readonly string[]; actionDescription?: string | null;
    speechText?: string | null }): Promise<VideoFolderClassification>;
  /** 首尾局部复核：只读原片的首尾窗口，不重新发送整套全片图片或完整视频。 */
  reviewBoundary?(input: { filePath: string; cacheDir: string; signal: AbortSignal;
    durationUs: number; boundary: VideoEffectiveBoundary; speech?: VideoBoundarySpeechContext | null;
    frameStepUs?: number | null; startUs?: number | null;
    sourceName?: string | null; logicalCode?: string | null;
    materialFields?: Record<string, string> }): Promise<VideoEffectiveBoundary>;
}

export async function listVideoContentModels(): Promise<Array<Pick<VideoContentModel, 'id' | 'name' | 'model'>>> {
  const { getAvailableProviders } = await import('../../script-providers/index.ts');
  return getAvailableProviders().filter(item => item.configured && item.enabled !== 0 && item.supportsVision)
    .map(({ id, name, model }) => ({ id, name, model }));
}

export async function resolveVideoContentModel(providerId: string): Promise<VideoContentModel> {
  const selected = (await listVideoContentModels()).find(item => item.id === providerId);
  if (!selected) throw new Error('请选择已配置并支持画面理解的模型');
  const { getProviderMeta } = await import('../../script-providers/index.ts');
  const executionScope = getProviderMeta(providerId)?.executionScope;
  // 把所选模型的真实图片容量一路带到宫格分析：此前调用点只传 dynamicGrid，
  // enforceGridCapacity 永远回落到 4 张 / 8 MiB 的保守默认。
  const imageCapacity = resolveVisionImageCapacity({ model: selected.model, executionScope: executionScope ?? 'unknown' });
  const assertSameModel = async () => {
    const current = (await listVideoContentModels()).find(item => item.id === selected.id);
    if (!current || current.model !== selected.model || getProviderMeta(providerId)?.executionScope !== executionScope) {
      throw new Error('画面分析模型或运行方式已变化，请重新选择');
    }
  };
  return { ...selected, executionScope: executionScope ?? undefined, imageCapacity,
    analyze: async input => {
      await assertSameModel();
      return analyzeVideoWithVision({ ...input, imageCapacity, videoJobId: input.assetId, providerId: selected.id, model: selected.model },
        { assertCurrent: assertSameModel });
    },
    classify: async input => {
      await assertSameModel();
      return classifyVideoMaterialFolders({ ...input, providerId: selected.id, model: selected.model });
    },
    reviewBoundary: async input => {
      await assertSameModel();
      const { completeJson } = await import('../../script-providers/index.ts');
      return reviewVideoBoundaryWithVision({
        ...input,
        provider: { id: selected.id, model: selected.model },
        complete: call => completeJson({
          providerId: selected.id, model: selected.model,
          systemPrompt: call.systemPrompt, userPrompt: call.userPrompt,
          temperature: 0.1, images: call.images, signal: input.signal,
        }),
      });
    },
  };
}
/** 画面结果也必须有实质描述；空 JSON 不能被记为分析成功。 */
export function assertVideoContentAnalysis(value: VideoContentAnalysis): void {
  if (!value.summary.trim() && !value.scenes.some(scene => scene.description.trim())) throw new Error('画面分析未返回有效内容说明');
}
