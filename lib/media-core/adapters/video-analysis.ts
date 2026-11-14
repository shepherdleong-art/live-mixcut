import fs from 'node:fs';
import path from 'node:path';
import { runFfmpeg, probeDurationSec } from '../../ffmpeg.ts';
import { FORMULA_MATERIAL_FOLDER_METHOD } from '../../live-mixcut/formula/material-folders.ts';
import {
  buildVideoAnalysisPrompt, buildVideoFolderClassificationPrompt, videoActionFrameLabel, videoActionFrameStepUs,
  VIDEO_ACTION_MAX_FRAMES, VIDEO_ANALYSIS_SYSTEM_PROMPT, VIDEO_FOLDER_CLASSIFICATION_SYSTEM_PROMPT,
  type VideoActionFrame,
} from './video-analysis-prompt.ts';

/** 分析方法：有效片段按正式拍摄状态的正片边界识别；动作打点单独保存。 */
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
  effectiveRange?: unknown;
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
  | 'model_entire' | 'partial' | 'reviewed_entire' | 'reviewed_partial' | 'incomplete';

/** 正片边界依据：为什么从这里进入正式状态、为什么在这里退出正式状态。 */
export interface VideoEffectiveBoundaryEvidence {
  startReason: string;
  endReason: string;
  startEvidence: string[];
  endEvidence: string[];
  /** 票 03 预留：是否使用了声音（口令/原声）证据。票 02 固定为 false。 */
  usedAudioEvidence: boolean;
  /** 票 03 预留：是否经过首尾局部复核。票 02 固定为 false。 */
  reviewed: boolean;
}

/**
 * 正片边界：进入正式拍摄状态到退出正式内容为止。
 * incomplete 时 startUs/endUs 为 null，调用方绝不能回退成整段。
 */
export interface VideoEffectiveBoundary {
  status: VideoEffectiveBoundaryStatus;
  startUs: number | null;
  endUs: number | null;
  evidence: VideoEffectiveBoundaryEvidence;
  /** 模型原始 effectiveRange；保存判断过程，不只留换算后的秒数。 */
  raw: unknown;
  /** 程序修正记录：缺字段、非法帧号、顺序修正、时间夹取。 */
  corrections: string[];
}

export interface VideoContentAnalysis {
  /** 旧分析没有这些项：method、durationUs、action、speechObservation、boundary。 */
  method?: string;
  durationUs?: number;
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

/** 整段素材按固定间隔抽帧；落在素材结尾之外的帧不要。 */
async function extractActionFrames(filePath: string, durationUs: number, stepUs: number, cacheDir: string, signal?: AbortSignal) {
  // 重试或旧目录里留下的图片不能冒充这次抽出的帧。
  fs.rmSync(cacheDir, { recursive: true, force: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  // eof_action=pass：只有一帧的短片也要留下这一帧，默认会被 fps 丢掉。
  await runFfmpeg(['-i', filePath, '-an', '-vf', `fps=1000000/${stepUs}:eof_action=pass,scale=960:960:force_original_aspect_ratio=decrease`,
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
  const boundary = readVideoEffectiveBoundary(raw.effectiveRange, frames, durationUs, stepUs);
  const summary = typeof raw.summary === 'string' ? raw.summary.trim() : '';
  const semanticTags = strings(raw.semanticTags);
  const coverFrameTimesUs = (Array.isArray(raw.coverFrames) ? raw.coverFrames : []).map(Number)
    .filter(index => Number.isInteger(index) && index >= 1 && index <= frames.length).map(index => frames[index - 1].timeUs);
  const speechObservation = readVideoSpeechObservation(raw.speech);
  return {
    method: VIDEO_BOUNDARY_ANALYSIS_METHOD,
    durationUs,
    summary,
    sellingPoints: strings(raw.sellingPoints),
    semanticTags,
    // 有效片段只由正片边界派生；动作打点不再决定区间。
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
  };
}
/** 画面结果也必须有实质描述；空 JSON 不能被记为分析成功。 */
export function assertVideoContentAnalysis(value: VideoContentAnalysis): void {
  if (!value.summary.trim() && !value.scenes.some(scene => scene.description.trim())) throw new Error('画面分析未返回有效内容说明');
}
