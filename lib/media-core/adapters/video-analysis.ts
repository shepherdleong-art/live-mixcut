import fs from 'node:fs';
import path from 'node:path';
import { runFfmpeg, probeDurationSec } from '../../ffmpeg.ts';
import { FORMULA_MATERIAL_FOLDER_METHOD } from '../../live-mixcut/formula/material-folders.ts';
import {
  buildVideoAnalysisPrompt, buildVideoFolderClassificationPrompt, videoActionFrameLabel, videoActionFrameStepUs,
  VIDEO_ACTION_MAX_FRAMES, VIDEO_ANALYSIS_SYSTEM_PROMPT, VIDEO_FOLDER_CLASSIFICATION_SYSTEM_PROMPT,
  type VideoActionFrame,
} from './video-analysis-prompt.ts';

/** 分析方法：有效片段从最关键的那一下算起。之前按画质挑有效片段的分析没有这一项，要重做。 */
export const VIDEO_ACTION_ANALYSIS_METHOD = 'action-frames/1';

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
  /** 最关键的那一下开始的时间；有效片段从这里算起。 */
  startUs: number;
  doneUs: number | null;
  /** 画面能用到的地方；有效片段到这里为止。 */
  endUs: number;
  prepUs: [number, number] | null;
  reason: string;
  stepUs: number;
}

export interface VideoContentAnalysis {
  /** 旧分析没有这些项：method、durationUs、action、speechObservation。 */
  method?: string;
  durationUs?: number;
  summary: string;
  sellingPoints: string[];
  semanticTags: string[];
  usableRanges: Array<{ startUs: number; endUs: number; qualityScore: number }>;
  qualityIssues: string[];
  coverFrameTimesUs: number[];
  scenes: Array<{ startUs: number; endUs: number; description: string; labels: string[]; qualityScore: number }>;
  action?: VideoActionMarks;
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
  const summary = typeof raw.summary === 'string' ? raw.summary.trim() : '';
  const semanticTags = strings(raw.semanticTags);
  const coverFrameTimesUs = (Array.isArray(raw.coverFrames) ? raw.coverFrames : []).map(Number)
    .filter(index => Number.isInteger(index) && index >= 1 && index <= frames.length).map(index => frames[index - 1].timeUs);
  const speechObservation = readVideoSpeechObservation(raw.speech);
  return {
    method: VIDEO_ACTION_ANALYSIS_METHOD,
    durationUs,
    summary,
    sellingPoints: strings(raw.sellingPoints),
    semanticTags,
    // 有效片段：从最关键的那一下，到最后一张能用的画面。
    usableRanges: [{ startUs: action.startUs, endUs: action.endUs, qualityScore: 1 }],
    qualityIssues: strings(raw.qualityIssues),
    coverFrameTimesUs,
    scenes: [{ startUs: 0, endUs: durationUs, description: action.description || summary, labels: semanticTags, qualityScore: 1 }],
    action,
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
