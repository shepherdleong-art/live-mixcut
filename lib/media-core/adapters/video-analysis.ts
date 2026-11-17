import fs from 'node:fs';
import path from 'node:path';
import {
  readAutomaticVideoBoundaryFacts, resolveAutomaticVideoBoundary,
  type AutomaticVideoBoundaryPolicy, type VideoAutomaticBoundaryFacts,
} from '../effective-boundary-policy.ts';
import { isCurrentLunaFinalMethod } from '../luna-boundary/final-method.ts';
import { runFfmpeg, probeDurationSec } from '../../ffmpeg.ts';
import { FORMULA_MATERIAL_FOLDER_METHOD } from '../../live-mixcut/formula/material-folders.ts';
import {
  buildVideoAnalysisPrompt, buildVideoBoundaryReviewPrompt, buildVideoFolderClassificationPrompt,
  videoActionFrameLabel, videoActionFrameStepUs, videoBoundaryReviewFrameLabel,
  VIDEO_ACTION_MAX_FRAMES, VIDEO_ANALYSIS_SYSTEM_PROMPT, VIDEO_BOUNDARY_REVIEW_EDGE_WINDOW_US,
  VIDEO_BOUNDARY_REVIEW_FRAMES_PER_EDGE, VIDEO_BOUNDARY_REVIEW_MAX_FRAMES, VIDEO_BOUNDARY_REVIEW_SYSTEM_PROMPT,
  VIDEO_FOLDER_CLASSIFICATION_SYSTEM_PROMPT,
  type VideoActionFrame, type VideoBoundaryReviewFrame,
} from './video-analysis-prompt.ts';

export {
  VIDEO_ACTION_MAX_FRAMES, VIDEO_BOUNDARY_REVIEW_EDGE_WINDOW_US,
  VIDEO_BOUNDARY_REVIEW_FRAMES_PER_EDGE, VIDEO_BOUNDARY_REVIEW_MAX_FRAMES,
  videoActionFrameStepUs,
} from './video-analysis-prompt.ts';

/** 画面观察缓存版本；自动有效片段使用独立的策略或事实方法，不重做已成功的视觉观察。 */
export const VIDEO_BOUNDARY_ANALYSIS_METHOD = 'boundary-frames/2';
/** 旧导入仍引用这个名字；与正片边界方法同值，避免同时存在两套方法版本。 */
export const VIDEO_ACTION_ANALYSIS_METHOD = VIDEO_BOUNDARY_ANALYSIS_METHOD;

interface RawAnalysis {
  summary?: unknown;
  sellingPoints?: unknown;
  semanticTags?: unknown;
  qualityIssues?: unknown;
  coverFrames?: unknown;
  action?: unknown;
  folders?: unknown;
  speech?: unknown;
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
    frameTimesUs: number[];
    providerId?: string; model?: string;
  };
  /** 复核模型原始返回，保存判断过程。 */
  raw?: unknown;
  /** 失败原因；只在该条失败时出现。 */
  message?: string;
  corrections?: string[];
}

export interface VideoContentAnalysis {
  /** 旧分析没有这些项：method、durationUs、frameStepUs、action、speechObservation、boundary。 */
  method?: string;
  durationUs?: number;
  /** 全片观察时的抽帧间隔；用于判断长素材是否需要局部复核。 */
  frameStepUs?: number;
  summary: string;
  sellingPoints: string[];
  semanticTags: string[];
  /** 由 boundary 派生；boundary 未完成时为空数组，不回退整段。 */
  usableRanges: Array<{ startUs: number; endUs: number; qualityScore: number }>;
  qualityIssues: string[];
  coverFrameTimesUs: number[];
  scenes: Array<{ startUs: number; endUs: number; description: string; labels: string[]; qualityScore: number }>;
  action?: VideoActionMarks;
  /** 正片边界；旧分析没有。incomplete 表示边界步骤未完成，不等于整段有效。 */
  boundary?: VideoEffectiveBoundary;
  /** 只见画面的事实：是否明确看到人物对镜头说话；背景交谈、画外音不算。 */
  speechObservation?: VideoSpeechObservation;
  /** 模型给的原始用途值，未做词表校验；服务端归类时统一去重、记录词表外值。 */
  folders?: unknown;
  /** 产生 folders 时使用的用途词表版本；旧分析没有该字段，视为旧词表。 */
  foldersMethod?: string;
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
export function readVideoActionMarks(raw: unknown, frames: readonly VideoActionFrame[], durationUs: number, stepUs: number): VideoActionMarks {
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
  let endUs = Number.isInteger(endFrame) && endFrame >= 1 && endFrame < frames.length
    ? Math.min(durationUs, frames[endFrame - 1].timeUs + Math.round(stepUs / 2)) : durationUs;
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
  durationUs: number, stepUs: number): VideoEffectiveBoundary {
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
    return { status: 'model_entire', startUs: 0, endUs: Math.round(durationUs), evidence, raw: value, corrections };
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
  let startUs = startFrame;
  let endUs = Number(value.endFrame) === frames.length
    ? durationUs
    : Math.min(durationUs, endFrame + Math.round(stepUs / 2));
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
export const VIDEO_BOUNDARY_REVIEW_METHOD = 'boundary-review/2';
/** 全片抽帧间隔达到 0.5 秒（约 25 秒以上素材）就认为过疏，需要首尾局部复核。 */
export const VIDEO_BOUNDARY_REVIEW_SPARSE_STEP_US = 500_000;

export interface VideoBoundaryReviewWindows {
  head: { startUs: number; endUs: number };
  tail: { startUs: number; endUs: number };
  headFrames: number; tailFrames: number; totalFrames: number;
  headIntervalUs: number; tailIntervalUs: number;
}

/**
 * 复核只读首尾候选窗口：各最多 5 秒、12 张；窗口不重叠并夹在文件内。
 *
 * 初判是合法部分区间（含 reviewed_partial）时，开头窗口围绕初判起点、
 * 结尾窗口围绕初判终点，而不是固定看文件首尾；初判整段、未完成或缺失时
 * 仍看文件首尾。单次复核图片总数不超过全片一次请求的上限。
 */
export function videoBoundaryReviewWindows(durationUs: number,
  boundary?: Pick<VideoEffectiveBoundary, 'status' | 'startUs' | 'endUs'> | null): VideoBoundaryReviewWindows {
  const duration = Math.max(0, Math.round(durationUs));
  const maxRadius = Math.floor(VIDEO_BOUNDARY_REVIEW_EDGE_WINDOW_US / 2);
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
    const edge = Math.min(VIDEO_BOUNDARY_REVIEW_EDGE_WINDOW_US, Math.floor(duration / 2));
    head = { startUs: 0, endUs: edge };
    tail = { startUs: duration - edge, endUs: duration };
  }
  // 极短素材也要保证至少一张，并让间隔不小于 50 毫秒（窗口本身更短时按窗口长度）。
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
const REVIEW_HEAD_SUSPICIOUS = /遮挡|门框|手部|设备|调机位|找构图|调整|等待|铺垫|未就位|没就位|镜头下移|摇镜|曝光|虚焦/;
const REVIEW_TAIL_SUSPICIOUS = /cut|口令|松懈|离场|看场外|撤镜|抖动|NG|笑场|撤离|走出画面|离开画面/i;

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
  if (boundary.review?.status === 'failed') return true;
  // 显式再次分析时升级局部复核；浏览/刷新不执行模型，旧有效边界暂时仍可读。
  if (boundary.review && boundary.review.method !== VIDEO_BOUNDARY_REVIEW_METHOD) return true;
  if (boundary.evidence.reviewed || boundary.status === 'reviewed_entire' || boundary.status === 'reviewed_partial') return false;
  if (boundary.status === 'model_entire') return true;
  const text = [boundary.evidence.startReason, boundary.evidence.endReason,
    ...boundary.evidence.startEvidence, ...boundary.evidence.endEvidence].join(' ');
  if (REVIEW_HEAD_SUSPICIOUS.test(text) || REVIEW_TAIL_SUSPICIOUS.test(text)) return true;
  if (videoBoundarySpeechHasCommandCue(input.speech)) return true;
  const stepUs = input.frameStepUs != null
    ? input.frameStepUs : input.durationUs ? videoActionFrameStepUs(input.durationUs) : 0;
  return stepUs >= VIDEO_BOUNDARY_REVIEW_SPARSE_STEP_US;
}

/** 只抽首尾候选窗口的密集帧；不读完整视频、也不重复发送整套全片图片。 */
async function extractBoundaryReviewFrames(filePath: string, windows: VideoBoundaryReviewWindows,
  cacheDir: string, signal?: AbortSignal): Promise<Array<VideoBoundaryReviewFrame & { file: string }>> {
  fs.rmSync(cacheDir, { recursive: true, force: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  const frames: Array<{ timeUs: number; edge: 'head' | 'tail'; file: string }> = [];
  for (const edge of ['head', 'tail'] as const) {
    const window = windows[edge];
    const count = edge === 'head' ? windows.headFrames : windows.tailFrames;
    const interval = edge === 'head' ? windows.headIntervalUs : windows.tailIntervalUs;
    if (!count || window.endUs <= window.startUs || interval <= 0) continue;
    const directory = path.join(cacheDir, edge);
    fs.mkdirSync(directory, { recursive: true });
    await runFfmpeg(['-ss', (window.startUs / 1_000_000).toFixed(6),
      '-t', ((window.endUs - window.startUs) / 1_000_000).toFixed(6), '-i', filePath, '-an',
      // 在输入侧截窗口，再延长最后一张用于采样收尾。否则 fps 的最后一个
      // 输出时刻会被输出侧 -t 舍弃，漏掉真正末帧。发送数量仍由 count 限制。
      '-vf', `tpad=stop_mode=clone:stop_duration=${(interval / 1_000_000).toFixed(6)},fps=1000000/${interval}:start_time=0:round=up:eof_action=pass,scale=960:960:force_original_aspect_ratio=decrease`,
      '-frames:v', String(count), '-q:v', '4', '-y', path.join(directory, 'f%04d.jpg')],
    { timeoutMs: 180_000, signal });
    signal?.throwIfAborted();
    const names = fs.readdirSync(directory).filter(name => /^f\d{4}\.jpg$/.test(name)).sort();
    for (const [position, name] of names.entries()) {
      const file = path.join(directory, name);
      if (fs.statSync(file).size <= 0) continue;
      // 输出时间按窗口起点换算回素材绝对时间；窗口最后一帧不会越过素材结尾。
      frames.push({ timeUs: Math.min(window.endUs - 1, window.startUs + position * interval), edge, file });
    }
  }
  frames.sort((left, right) => left.timeUs - right.timeUs);
  if (!frames.length) throw new Error('边界复核抽帧失败：没有抽出任何画面，请检查视频画面是否可解码');
  return frames.map((frame, position) => ({ ...frame, index: position + 1 }));
}

export interface VideoBoundaryReviewInput {
  frames: readonly VideoBoundaryReviewFrame[];
  windows: VideoBoundaryReviewWindows;
  durationUs: number;
  initial: VideoEffectiveBoundary;
  speech?: VideoBoundarySpeechContext | null;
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
  const corrections: string[] = [];
  let status: VideoEffectiveBoundaryStatus;
  let startUs: number;
  let endUs: number;
  const initialPartial = input.initial.startUs !== null && input.initial.endUs !== null
    && (input.initial.status === 'partial' || input.initial.status === 'reviewed_partial');
  if (kind === 'entire') {
    if (initialPartial) {
      // 复核倾向整段也不能把合法部分区间扩大；只确认原区间。
      status = 'reviewed_partial';
      startUs = input.initial.startUs!;
      endUs = input.initial.endUs!;
      corrections.push('复核倾向整段，但合法部分区间只确认不扩大');
    } else {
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
    const interval = endFrame.edge === 'tail' ? input.windows.tailIntervalUs : input.windows.headIntervalUs;
    const reviewedStart = startFrame.timeUs;
    const reviewedEnd = endFrame.index === input.frames.length
      ? input.durationUs
      : Math.min(input.durationUs, endFrame.timeUs + Math.round(interval / 2));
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
  const windows = videoBoundaryReviewWindows(durationUs, input.boundary);
  const extracted = await extractBoundaryReviewFrames(input.filePath, windows, input.cacheDir, input.signal);
  const frames: VideoBoundaryReviewFrame[] = extracted.map(({ index, timeUs, edge }) => ({ index, timeUs, edge }));
  const images = extracted.map(frame => ({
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
  const boundary = readVideoBoundaryReview(raw, { frames, windows, durationUs, initial: input.boundary, speech: input.speech });
  return {
    ...boundary,
    review: boundary.review ? {
      ...boundary.review,
      request: {
        images: images.length,
        headWindowUs: [windows.head.startUs, windows.head.endUs],
        tailWindowUs: [windows.tail.startUs, windows.tail.endUs],
        frameTimesUs: frames.map(frame => frame.timeUs),
        providerId: input.provider.id, model: input.provider.model,
      },
    } : boundary.review,
  };
}

/** 整段素材按固定间隔抽帧；落在素材结尾之外的帧不要。 */
async function extractActionFrames(filePath: string, durationUs: number, stepUs: number, cacheDir: string, signal?: AbortSignal) {
  // 重试或旧目录里留下的图片不能冒充这次抽出的帧。
  fs.rmSync(cacheDir, { recursive: true, force: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  // round=up 保留采样时刻之前最近的一帧，尤其 0 秒必须保留实际首帧。
  // 默认 round=near 会取半个间隔之后的图，却被标成 0 秒，漏掉短暂的准备画面。
  // eof_action=pass：只有一帧的短片也要留下这一帧。
  await runFfmpeg(['-i', filePath, '-an', '-vf', `fps=1000000/${stepUs}:start_time=0:round=up:eof_action=pass,scale=960:960:force_original_aspect_ratio=decrease`,
    '-frames:v', String(VIDEO_ACTION_MAX_FRAMES + 1), '-q:v', '4', '-y', path.join(cacheDir, 'f%04d.jpg')],
  { timeoutMs: 180_000, signal });
  signal?.throwIfAborted();
  const frames = fs.readdirSync(cacheDir).filter(name => /^f\d{4}\.jpg$/.test(name)).sort()
    .map((name, position) => ({ timeUs: position * stepUs, file: path.join(cacheDir, name) }))
    .filter((frame, position) => (position === 0 || frame.timeUs < durationUs) && fs.statSync(frame.file).size > 0)
    .slice(0, VIDEO_ACTION_MAX_FRAMES)
    .map((frame, position) => ({ ...frame, index: position + 1 }));
  if (!frames.length) throw new Error('素材画面抽取失败：没有抽出任何画面，请检查视频画面是否可解码');
  return frames;
}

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
}): Promise<VideoContentAnalysis> {
  input.signal?.throwIfAborted();
  const durationSec = await probeDurationSec(input.filePath, { signal: input.signal });
  const durationUs = Math.round(durationSec * 1_000_000);
  const stepUs = videoActionFrameStepUs(durationUs);
  const extracted = await extractActionFrames(input.filePath, durationUs, stepUs, input.cacheDir, input.signal);
  const frames: VideoActionFrame[] = extracted.map(({ index, timeUs }) => ({ index, timeUs }));
  const images = extracted.map(frame => ({ mimeType: 'image/jpeg', imageBase64: fs.readFileSync(frame.file).toString('base64'),
    label: videoActionFrameLabel(frame) }));
  const { completeJson } = await import('../../script-providers/index.ts');
  const raw = await completeJson<RawAnalysis>({
    providerId: input.providerId,
    ...(input.model ? { model: input.model } : {}),
    systemPrompt: VIDEO_ANALYSIS_SYSTEM_PROMPT,
    userPrompt: buildVideoAnalysisPrompt({ sourceName: input.sourceName ?? null, logicalCode: input.logicalCode,
      materialFields: input.materialFields, durationUs, frames, stepUs }),
    temperature: 0.2,
    images,
    signal: input.signal,
  });
  const action = readVideoActionMarks(raw.action, frames, durationUs, stepUs);
  const boundary = resolveAutomaticVideoBoundary({ durationUs });
  const summary = typeof raw.summary === 'string' ? raw.summary.trim() : '';
  const semanticTags = strings(raw.semanticTags);
  const coverFrameTimesUs = (Array.isArray(raw.coverFrames) ? raw.coverFrames : []).map(Number)
    .filter(index => Number.isInteger(index) && index >= 1 && index <= frames.length).map(index => frames[index - 1].timeUs);
  const speechObservation = readVideoSpeechObservation(raw.speech);
  return {
    method: VIDEO_BOUNDARY_ANALYSIS_METHOD,
    durationUs,
    frameStepUs: stepUs,
    summary,
    sellingPoints: strings(raw.sellingPoints),
    semanticTags,
    // 视觉响应不决定区间；声音完成后再按口令更新默认边界。
    usableRanges: videoEffectiveUsableRanges(boundary),
    qualityIssues: strings(raw.qualityIssues),
    coverFrameTimesUs,
    scenes: [{ startUs: 0, endUs: durationUs, description: action.description || summary, labels: semanticTags, qualityScore: 1 }],
    action,
    boundary,
    speechObservation,
    ...('folders' in raw ? { folders: raw.folders, foldersMethod: FORMULA_MATERIAL_FOLDER_METHOD } : {}),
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
  analyze(input: { filePath: string; assetId: string; cacheDir: string; signal: AbortSignal;
    sourceName?: string | null; logicalCode?: string | null; materialFields?: Record<string, string> }): Promise<VideoContentAnalysis>;
  /** 已有观察缓存补归类；不需要重新抽帧或上传媒体。 */
  classify?(input: { signal: AbortSignal; sourceName?: string | null; logicalCode?: string | null;
    materialFields?: Record<string, string>; summary: string; scenes: readonly string[];
    sellingPoints: readonly string[]; semanticTags: readonly string[]; actionDescription?: string | null;
    speechText?: string | null }): Promise<VideoFolderClassification>;
  /** 首尾局部复核：只读原片的首尾窗口，不重新发送整套全片图片或完整视频。 */
  reviewBoundary?(input: { filePath: string; cacheDir: string; signal: AbortSignal;
    durationUs: number; boundary: VideoEffectiveBoundary; speech?: VideoBoundarySpeechContext | null;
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
  const assertSameModel = async () => {
    const current = (await listVideoContentModels()).find(item => item.id === selected.id);
    if (!current || current.model !== selected.model || getProviderMeta(providerId)?.executionScope !== executionScope) {
      throw new Error('画面分析模型或运行方式已变化，请重新选择');
    }
  };
  return { ...selected,
    analyze: async input => {
      await assertSameModel();
      return analyzeVideoWithVision({ ...input, videoJobId: input.assetId, providerId: selected.id, model: selected.model });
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
