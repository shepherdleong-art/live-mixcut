import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { runFfmpeg } from '../../ffmpeg.ts';
import { withMediaLane } from '../media-work-pool.ts';
import {
  LUNA_COARSE_METHOD, LUNA_COARSE_PROMPT_METHOD, LUNA_COARSE_WINDOW_PROMPT_METHOD, LUNA_CONSERVATIVE_MAX_ENCODED_BYTES,
  LUNA_CONSERVATIVE_MAX_IMAGES, LUNA_ENDPOINT_CACHE_PROMPT_METHODS, LUNA_ENDPOINT_METHOD, LUNA_ENDPOINT_PROMPT_METHOD,
  LUNA_PARSER_METHOD, LUNA_SAMPLING_METHOD, LUNA_STAGE_CACHE_METHOD,
  lunaStageFactReusable,
  type LunaCoarseStageFact, type LunaEndpointStageFact, type LunaMotionEvidence,
  type LunaParsedCoarseResponse, type LunaProviderSnapshot, type LunaRequestImage, type LunaResponseMetadata,
  type LunaSpeechReference, type LunaStageBudgetEvidence, type LunaStageCacheIdentity,
  type LunaStageFailure, type LunaStageRequestEvidence, type LunaStageResponseEvidence,
} from './contracts.ts';
import { estimateLunaMotionFromJpeg, LUNA_MOTION_METHOD, type LunaMotionMeasurement } from './motion.ts';
import { parseLunaCoarseResponse, parseLunaEndpointResponse } from './parsing.ts';
import {
  buildLunaCoarsePrompt, buildLunaEndpointPrompt, lunaPromptImageLabels, LUNA_BOUNDARY_SYSTEM_PROMPT,
} from './prompts.ts';
import {
  lunaBoundaryReviewIntervals, lunaCoarseSamples, lunaReviewFrameSelection,
  type LunaPreparedFrame, type LunaRangeUs, type LunaReviewEdge, type LunaSelectedFrame,
} from './sampling.ts';
import { prepareLunaVideo, type LunaPreparedVideo } from './probe.ts';
import {
  canonicalProviderModel,
  declaredVisionActionImageLimit,
} from '../vision-image-capacity.ts';

const TEMPERATURE = 1;
const MAX_TOKENS = 8192;
/**
 * 输出预算：推理型模型（公司 DeepSeek 一类）的思考过程也占输出 Token，
 * 固定 8192 会在粗定位阶段就被截断，拿不到 JSON。供应商自己声明了更大的
 * 输出上限时按它来，否则保持保守默认。
 */
function outputTokenBudget(provider: { maxTokens?: number | null }): number {
  const declared = typeof provider.maxTokens === 'number' && Number.isFinite(provider.maxTokens)
    ? Math.floor(provider.maxTokens) : 0;
  return Math.max(MAX_TOKENS, declared);
}
const MOTION_MAX_GAP_US = 250_000;
const TAIL_SEEK_MIN_START_US = 5_000_000;
const TAIL_SEEK_PREROLL_US = 250_000;
// Bound read-ahead per original. Every request still takes a run-level permit when scheduled.
const MAX_PENDING_COARSE_WINDOWS = 2;

export interface LunaBoundaryStageProviderInput {
  id: string;
  name: string;
  model: string;
  /** Exact aliases accepted in addition to model case/separator normalization. */
  modelAliases?: string[];
  executionScope: string;
  supportsImageInput?: boolean;
  /** Provider-declared output budget; reasoning models need headroom beyond the conservative default. */
  maxTokens?: number | null;
  /** Provider-declared capacity only; absence must not be treated as unlimited. */
  imageLimit?: number | null;
  encodedByteLimit?: number | null;
}

export interface LunaStageCompletionRequest {
  stage: 'coarse' | 'head_review' | 'end_review';
  systemPrompt: string;
  userPrompt: string;
  temperature: number;
  maxTokens: number;
  images: Array<{ mimeType: 'image/jpeg'; imageBase64: string; label: string }>;
  signal?: AbortSignal;
  preserveImageBytes: true;
  onResponseMetadata?: (metadata: LunaResponseMetadata) => void;
}

export interface LunaStageCompletionResult {
  raw: unknown;
  metadata?: Partial<LunaResponseMetadata> | null;
}

export interface LunaBoundaryStageRuntime {
  provider: LunaBoundaryStageProviderInput;
  complete: (request: LunaStageCompletionRequest) => Promise<LunaStageCompletionResult>;
  assertProvider?: () => Promise<void> | void;
  maxImages?: number;
  maxEncodedBytes?: number;
  /** Content-keyed loader. A hit must avoid the provider completion while retaining original evidence. */
  loadStage?: (identity: LunaStageCacheIdentity) =>
    Promise<LunaCoarseStageFact | LunaEndpointStageFact | null>;
}

export interface LunaPreparedStageInput {
  prepared: LunaPreparedVideo;
  cacheDir: string;
  projectTaskScope: string;
  contentFingerprint: string;
  signal?: AbortSignal;
  sourceName?: string | null;
  logicalCode?: string | null;
  speechReference?: LunaSpeechReference | null;
  /** Stable identity for the ASR cache row/transcription method used by the prompt. */
  asrEvidenceIdentityJson?: string | null;
  /** Cleaning method is part of the evidence semantics even when raw words are unchanged. */
  asrCleaningMethod?: string | null;
}

export interface LunaCoarseStageInput extends LunaPreparedStageInput {
  /** Apply the caller's timeout and rate-limit handling to each model request. */
  callRequest?: <T>(operation: (signal: AbortSignal) => Promise<T>, signal: AbortSignal,
    onTerminalFailure: (error: unknown) => void) => Promise<T>;
}

export interface LunaEndpointStageInput extends LunaPreparedStageInput {
  edge: LunaReviewEdge;
  candidateUs: number;
  reviewRequestId?: string;
}

export interface LunaBoundaryStages {
  readonly provider: LunaProviderSnapshot;
  readonly maxImages: number;
  readonly maxEncodedBytes: number;
  readonly schedulesCoarseRequests?: true;
  prepareVideo(input: { filePath: string; signal?: AbortSignal }): Promise<LunaPreparedVideo>;
  locateCoarse(input: LunaCoarseStageInput): Promise<LunaCoarseStageFact>;
  reviewEndpoint(input: LunaEndpointStageInput): Promise<LunaEndpointStageFact>;
}

/** The orchestrator decides which visual endpoints are still needed after strict command detection. */
export function lunaReviewEdgesNeeded(input: {
  startCommandControlled: boolean;
  endCommandControlled: boolean;
}): LunaReviewEdge[] {
  return [
    ...(input.startCommandControlled ? [] : ['head' as const]),
    ...(input.endCommandControlled ? [] : ['tail' as const]),
  ];
}

class StageFailure extends Error {
  readonly code: LunaStageFailure['code'];

  constructor(code: LunaStageFailure['code'], message: string) {
    super(message);
    this.name = 'LunaStageFailure';
    this.code = code;
  }
}

interface PackagedImage {
  frame: LunaSelectedFrame;
  file: string;
  buffer: Buffer;
  sha256: string;
  encodedBytes: number;
}

function hash(value: string | Buffer): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function stageFailure(error: unknown, fallback: LunaStageFailure['code']): LunaStageFailure {
  return {
    code: error instanceof StageFailure ? error.code : fallback,
    message: error instanceof Error ? error.message : String(error),
  };
}

function normalizedProvider(input: LunaBoundaryStageProviderInput, runtime: LunaBoundaryStageRuntime): LunaProviderSnapshot {
  const declaredImage = Number.isSafeInteger(input.imageLimit) && Number(input.imageLimit) > 0
    ? Number(input.imageLimit) : null;
  const declaredBytes = Number.isSafeInteger(input.encodedByteLimit) && Number(input.encodedByteLimit) > 0
    ? Number(input.encodedByteLimit) : null;
  const fallbackImages = Number.isSafeInteger(runtime.maxImages) && Number(runtime.maxImages) > 0
    ? Number(runtime.maxImages) : LUNA_CONSERVATIVE_MAX_IMAGES;
  const fallbackBytes = Number.isSafeInteger(runtime.maxEncodedBytes) && Number(runtime.maxEncodedBytes) > 0
    ? Number(runtime.maxEncodedBytes) : LUNA_CONSERVATIVE_MAX_ENCODED_BYTES;
  return {
    id: input.id,
    name: input.name,
    model: input.model,
    modelAliases: [...new Set((input.modelAliases ?? []).map(alias => alias.trim()).filter(Boolean))],
    executionScope: input.executionScope,
    supportsImageInput: input.supportsImageInput !== false,
    maxTokens: Number.isSafeInteger(input.maxTokens) && Number(input.maxTokens) > 0 ? Number(input.maxTokens) : null,
    capacity: {
      source: declaredImage !== null || declaredBytes !== null ? 'provider_declared' : 'conservative_application_limit',
      imageLimit: declaredImage ?? fallbackImages,
      encodedByteLimit: declaredBytes ?? fallbackBytes,
      providerDeclaredImageLimit: declaredImage,
      providerDeclaredEncodedByteLimit: declaredBytes,
    },
  };
}

function sameSource(left: LunaPreparedVideo['source'], filePath: string): boolean {
  try {
    const current = fs.statSync(filePath);
    return current.isFile() && current.size === left.size && current.mtimeMs === left.mtimeMs;
  } catch {
    return false;
  }
}

function assertSourceUnchanged(prepared: LunaPreparedVideo): void {
  if (!sameSource(prepared.source, prepared.source.path)) {
    throw new StageFailure('media_probe_failed', '原片身份在 Luna 阶段取证期间发生变化');
  }
}

async function extractFrames(input: {
  filePath: string;
  frames: readonly LunaSelectedFrame[];
  directory: string;
  tailSeekTimeBase?: string | null;
  signal?: AbortSignal;
}): Promise<string[]> {
  input.signal?.throwIfAborted();
  const indexes = [...new Set(input.frames.map(frame => frame.sourceIndex))];
  if (!indexes.length) throw new StageFailure('frame_extraction_failed', 'Luna 阶段没有可抽取的画面');
  const capture = async (selection: string, seek?: { startUs: number; pts: number[]; timeBase: string }) => {
    fs.rmSync(input.directory, { recursive: true, force: true });
    fs.mkdirSync(input.directory, { recursive: true });
    let log = '';
    await withMediaLane('analysis', () => runFfmpeg([
      ...(seek ? ['-xerror', '-copyts', '-seek_timestamp', '1', '-ss', (seek.startUs / 1_000_000).toFixed(6)] : []),
      '-i', input.filePath, '-an',
      '-vf', `select='${selection}',scale=960:960:force_original_aspect_ratio=decrease${seek ? ',showinfo' : ''}`,
      '-fps_mode', 'passthrough', '-frames:v', String(indexes.length),
      '-q:v', '4', '-y', path.join(input.directory, 'f%04d.jpg'),
    ], { timeoutMs: 180_000, signal: input.signal,
      onStderrChunk: seek ? chunk => { log = (log + chunk).slice(-120_000); } : undefined }), input.signal);
    input.signal?.throwIfAborted();
    if (seek) {
      const timeBase = /config in time_base:\s*(\d+\/\d+)/u.exec(log)?.[1];
      const pts = [...log.matchAll(/\bn:\s*\d+\s+pts:\s*(-?\d+)/gu)].map(match => Number(match[1]));
      if (timeBase !== seek.timeBase || pts.length !== seek.pts.length
        || pts.some((value, index) => value !== seek.pts[index])) {
        throw new Error('Luna 跳转抽帧的时间戳与取证帧不一致');
      }
    }
    const files = fs.readdirSync(input.directory).filter(name => /^f\d{4}\.jpg$/.test(name)).sort()
      .map(name => path.join(input.directory, name));
    if (files.length !== indexes.length || files.some(file => fs.statSync(file).size <= 0)) {
      throw new Error(`Luna 抽帧数量不一致：期望 ${indexes.length}，实际 ${files.length}`);
    }
    return files;
  };
  const timeBase = input.tailSeekTimeBase;
  const first = input.frames[0];
  // Only seek when every selected source timestamp can be recovered from an exact stream tick.
  if (timeBase && first.timeUs >= TAIL_SEEK_MIN_START_US && first.sourcePtsUs > TAIL_SEEK_PREROLL_US
    && indexes.length === input.frames.length && /^\d+\/\d+$/u.test(timeBase)) {
    const [num, den] = timeBase.split('/').map(Number);
    const usPerTick = num * 1_000_000 / den;
    const pts = input.frames.map(frame => Math.round(frame.sourcePtsUs / usPerTick));
    if (Number.isFinite(usPerTick) && usPerTick >= 1 && pts.every((value, index) => Number.isSafeInteger(value)
      && Math.round(value * usPerTick) === input.frames[index].sourcePtsUs
      && (index === 0 || value > pts[index - 1]))) {
      try {
        return await capture(pts.map(value => `eq(pts,${value})`).join('+'), {
          startUs: first.sourcePtsUs - TAIL_SEEK_PREROLL_US, pts, timeBase,
        });
      } catch (error) {
        if (isAbort(error)) throw error;
        input.signal?.throwIfAborted();
      }
    }
  }
  try {
    return await capture(indexes.map(index => `eq(n,${index})`).join('+'));
  } catch (error) {
    if (isAbort(error)) throw error;
    throw new StageFailure('frame_extraction_failed',
      `Luna 抽帧失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

function packageImages(frames: readonly LunaSelectedFrame[], files: readonly string[],
  signal?: AbortSignal): PackagedImage[] {
  if (frames.length !== files.length) throw new StageFailure('image_read_failed', 'Luna 图片清单和抽帧数量不一致');
  return frames.map((frame, index) => {
    signal?.throwIfAborted();
    let buffer: Buffer;
    try {
      buffer = fs.readFileSync(files[index]);
    } catch (error) {
      throw new StageFailure('image_read_failed',
        `Luna 图片读取失败：${error instanceof Error ? error.message : String(error)}`);
    }
    return { frame, file: files[index], buffer, sha256: hash(buffer), encodedBytes: buffer.length };
  });
}

type ReviewImageGroup = [number] | [number, number];

function pairReviewFrames(frames: readonly LunaSelectedFrame[], intervals: readonly LunaRangeUs[],
  limit: number): ReviewImageGroup[] | null {
  let pairsNeeded = frames.length - limit;
  const groups: ReviewImageGroup[] = [];
  for (let index = 0; index < frames.length; index += 1) {
    const frame = frames[index];
    const next = frames[index + 1];
    // Keep the first and last source pictures as standalone images and do not pair across windows.
    if (pairsNeeded > 0 && index > 0 && index + 1 < frames.length - 1
      && !frame.contextOnly && !next.contextOnly
      && intervals.some(interval => frame.timeUs >= interval.startUs && next.timeUs < interval.endUs)) {
      groups.push([index, index + 1]);
      index += 1;
      pairsNeeded -= 1;
    } else {
      groups.push([index]);
    }
  }
  return pairsNeeded === 0 ? groups : null;
}

interface SubmittedImage {
  frameIds: string[];
  label: string;
  sha256: string;
  encodedBytes: number;
  buffer: Buffer;
}

async function composeReviewImages(groups: readonly ReviewImageGroup[], images: readonly PackagedImage[],
  labels: readonly string[], signal?: AbortSignal): Promise<SubmittedImage[]> {
  const submitted: SubmittedImage[] = [];
  for (const [leftIndex, rightIndex] of groups) {
    signal?.throwIfAborted();
    const first = images[leftIndex];
    if (rightIndex === undefined) {
      submitted.push({ frameIds: [first.frame.frameId], label: labels[leftIndex],
        sha256: first.sha256, encodedBytes: first.encodedBytes, buffer: first.buffer });
      continue;
    }
    const second = images[rightIndex];
    const [a, b] = await Promise.all([sharp(first.buffer).metadata(), sharp(second.buffer).metadata()]);
    if (!a.width || !a.height || !b.width || !b.height) {
      throw new StageFailure('image_read_failed', '无法读取端点复核合图的画面尺寸');
    }
    const horizontal = Math.max(a.height, b.height) > Math.max(a.width, b.width);
    const width = horizontal ? a.width + b.width : Math.max(a.width, b.width);
    const height = horizontal ? Math.max(a.height, b.height) : a.height + b.height;
    const buffer = await sharp({ create: { width, height, channels: 3, background: '#000000' } })
      .composite([
        { input: first.buffer, left: 0, top: 0 },
        { input: second.buffer, left: horizontal ? a.width : 0, top: horizontal ? 0 : a.height },
      ])
      .jpeg({ quality: 90 }).toBuffer();
    const label = horizontal ? `左图 ${labels[leftIndex]}\n右图 ${labels[rightIndex]}`
      : `上图 ${labels[leftIndex]}\n下图 ${labels[rightIndex]}`;
    submitted.push({ frameIds: [first.frame.frameId, second.frame.frameId], label,
      sha256: hash(buffer), encodedBytes: buffer.length, buffer });
  }
  return submitted;
}

function budgetEvidence(images: readonly { encodedBytes: number }[], provider: LunaProviderSnapshot,
  systemPrompt: string, userPrompt: string): LunaStageBudgetEvidence {
  const encodedBytes = images.reduce((total, image) => total + image.encodedBytes, 0);
  const base64Bytes = images.reduce((total, image) => total + Math.ceil(image.encodedBytes / 3) * 4, 0);
  return {
    maxImages: provider.capacity.imageLimit,
    maxEncodedBytes: provider.capacity.encodedByteLimit,
    imageCount: images.length,
    encodedBytes,
    base64Bytes,
    estimatedJsonBytes: Buffer.byteLength(systemPrompt) + Buffer.byteLength(userPrompt) + base64Bytes
      + images.length * 160,
    source: provider.capacity.source,
  };
}

function enforceBudget(budget: LunaStageBudgetEvidence): void {
  if (budget.imageCount > budget.maxImages) {
    throw new StageFailure('capacity_exceeded',
      `Luna 阶段需要 ${budget.imageCount} 张图，超过 ${budget.maxImages} 张容量；不截掉画面或降低采样率`);
  }
  if (budget.encodedBytes > budget.maxEncodedBytes) {
    throw new StageFailure('capacity_exceeded',
      `Luna 阶段输入 ${budget.encodedBytes} 字节，超过 ${budget.maxEncodedBytes} 字节容量；不压缩或稀释输入`);
  }
}

function splitCoarseImages<T extends { encodedBytes: number }>(images: readonly T[], maxBytes: number): T[][] {
  const batches: T[][] = [];
  let bytes = 0;
  let batch: T[] = [];
  for (const image of images) {
    if (batch.length && bytes + image.encodedBytes > maxBytes) {
      batches.push(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(image);
    bytes += image.encodedBytes;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

/** Keep observing late rejections even after the caller leaves on cancellation or expiry. */
export function waitForLunaStage<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => signal.removeEventListener('abort', onAbort);
    const onAbort = () => { cleanup(); reject(signal.reason); };
    signal.addEventListener('abort', onAbort, { once: true });
    operation.then(value => { cleanup(); resolve(value); }, error => { cleanup(); reject(error); });
    if (signal.aborted) onAbort();
  });
}

function mergeCoarseWindows(windows: readonly LunaParsedCoarseResponse[]): LunaParsedCoarseResponse {
  const observations = windows.map(window => window.evidence!);
  const first = observations.findIndex(window => window.rangeUs !== null);
  const last = observations.findLastIndex(window => window.rangeUs !== null);
  const head = observations[first >= 0 ? first : 0];
  const tail = observations[last >= 0 ? last : observations.length - 1];
  const hasGap = observations.slice(first + 1, last).some(window => window.rangeStatus === 'no_usable');
  const rangeUs = head.rangeUs && tail.rangeUs && !hasGap
    ? { startUs: head.rangeUs.startUs, endUs: tail.rangeUs.endUs } : null;
  const warnings = [...new Set(windows.flatMap(window =>
    rangeUs && window.evidence?.rangeStatus === 'no_usable' ? [] : window.warnings))];
  if (hasGap) warnings.push('分段粗定位发现正式画面中间有不可用区段，需确认连续的有效片段');
  const rangeStatus = first < 0 ? 'no_usable' : rangeUs && observations.every(
    window => window.rangeStatus !== 'uncertain',
  ) ? 'confident' : 'uncertain';
  return {
    status: rangeStatus === 'confident' ? 'complete' : 'uncertain',
    evidence: {
      summary: observations.map(window => window.summary).join('。'),
      cameraSegments: observations.flatMap(window => window.cameraSegments),
      rangeUs,
      rangeStatus,
      ...(hasGap ? { continuity: 'internal_gap' } : {}),
      inBoundary: head.inBoundary,
      outBoundary: tail.outBoundary,
      limitations: [...new Set(observations.flatMap(window => window.limitations))],
    },
    warnings,
    corrections: windows.flatMap(window => window.corrections),
    failure: null,
  };
}

function imageEvidence(images: readonly PackagedImage[]): LunaRequestImage[] {
  const labels = lunaPromptImageLabels(images.map(image => image.frame));
  return images.map((image, index) => ({
    index: index + 1,
    frameId: image.frame.frameId,
    timeUs: image.frame.timeUs,
    sourcePtsUs: image.frame.sourcePtsUs,
    contextOnly: image.frame.contextOnly,
    label: labels[index],
    sha256: image.sha256,
    encodedBytes: image.encodedBytes,
    cacheName: path.basename(image.file),
  }));
}

function requestEvidence(input: {
  method: string;
  systemPrompt: string;
  userPrompt: string;
  images: readonly PackagedImage[];
  submittedImages?: readonly SubmittedImage[];
  intervalsUs: readonly LunaRangeUs[];
  provider: LunaProviderSnapshot;
}): LunaStageRequestEvidence {
  const budget = budgetEvidence(input.submittedImages ?? input.images, input.provider, input.systemPrompt, input.userPrompt);
  return {
    method: input.method,
    systemPrompt: input.systemPrompt,
    userPrompt: input.userPrompt,
    promptSha256: hash(`${input.systemPrompt}\n${input.userPrompt}`),
    images: imageEvidence(input.images),
    ...(input.submittedImages ? { imageParts: input.submittedImages.map(({ frameIds, label, sha256, encodedBytes }) => (
      { frameIds, label, sha256, encodedBytes }
    )) } : {}),
    intervalsUs: input.intervalsUs.map(interval => ({ ...interval })),
    budget,
  };
}

function responseMetadata(value: Partial<LunaResponseMetadata> | null | undefined,
  provider: LunaProviderSnapshot): LunaResponseMetadata {
  return {
    requestedModel: typeof value?.requestedModel === 'string' ? value.requestedModel : provider.model,
    responseModel: typeof value?.responseModel === 'string' && value.responseModel.trim()
      ? value.responseModel.trim() : null,
    httpStatus: typeof value?.httpStatus === 'number' && Number.isFinite(value.httpStatus)
      ? value.httpStatus : null,
    requestId: typeof value?.requestId === 'string' ? value.requestId : null,
  };
}

function assertResponseIdentity(metadata: LunaResponseMetadata, provider: LunaProviderSnapshot): void {
  if (!metadata.responseModel) {
    throw new StageFailure('provider_identity_mismatch',
      '提供方没有返回响应模型身份，无法证明固定 Luna 配置实际生效，未采用该阶段结果');
  }
  if (metadata.requestedModel && metadata.requestedModel !== provider.model) {
    throw new StageFailure('provider_identity_mismatch',
      `请求模型 ${metadata.requestedModel} 与固定配置 ${provider.model} 不一致`);
  }
  const acceptedModels = new Set([provider.model, ...(provider.modelAliases ?? [])].map(canonicalProviderModel));
  if (metadata.responseModel && !acceptedModels.has(canonicalProviderModel(metadata.responseModel))) {
    throw new StageFailure('provider_identity_mismatch',
      `响应模型 ${metadata.responseModel} 与固定配置 ${provider.model} 及其声明别名不一致，不自动换模型`);
  }
}

function cacheIdentity(input: {
  stage: LunaStageCacheIdentity['stage'];
  prepared: LunaPreparedVideo;
  projectTaskScope: string;
  contentFingerprint: string;
  provider: LunaProviderSnapshot;
  promptMethod: string;
  motion: boolean;
  frames: readonly LunaSelectedFrame[];
  imageGroupSizes?: number[];
  intervalsUs: readonly LunaRangeUs[];
  candidateUs: number | null;
  speechReference?: LunaSpeechReference | null;
  sourceName?: string | null;
  logicalCode?: string | null;
  asrEvidenceIdentityJson?: string | null;
  asrCleaningMethod?: string | null;
  reviewRequestId?: string;
}): LunaStageCacheIdentity {
  const speechSha256 = input.speechReference ? hash(JSON.stringify(input.speechReference)) : null;
  const promptInputsSha256 = hash(JSON.stringify({
    sourceName: input.sourceName?.trim() || null,
    logicalCode: input.logicalCode?.trim() || null,
    ...(input.reviewRequestId ? { reviewRequestId: input.reviewRequestId } : {}),
  }));
  const asrEvidenceSha256 = input.speechReference || input.asrEvidenceIdentityJson || input.asrCleaningMethod
    ? hash(JSON.stringify({
      speechReference: input.speechReference ?? null,
      asrEvidenceIdentityJson: input.asrEvidenceIdentityJson ?? null,
      asrCleaningMethod: input.asrCleaningMethod ?? null,
    }))
    : null;
  const stageMethod: LunaStageCacheIdentity['methods']['stage'] = input.stage === 'coarse'
    ? LUNA_COARSE_METHOD : LUNA_ENDPOINT_METHOD;
  const keyInput: Omit<LunaStageCacheIdentity, 'key'> = {
    method: LUNA_STAGE_CACHE_METHOD,
    stage: input.stage,
    projectTaskScope: input.projectTaskScope,
    contentFingerprint: input.contentFingerprint,
    videoStream: {
      containerStartUs: input.prepared.timing.containerStartUs,
      sourceStartUs: input.prepared.timing.sourceStartUs,
      sourceEndUs: input.prepared.timing.sourceEndUs,
      durationUs: input.prepared.timing.durationUs,
      frameRate: input.prepared.timing.frameRate,
      variableFrameRate: input.prepared.timing.variableFrameRate,
      frameCount: input.prepared.timing.frameCount,
    },
    provider: {
      id: input.provider.id,
      model: input.provider.model,
      executionScope: input.provider.executionScope,
    },
    methods: {
      stage: stageMethod,
      prompt: input.promptMethod,
      sampling: LUNA_SAMPLING_METHOD,
      motion: input.motion ? LUNA_MOTION_METHOD : null,
      parser: LUNA_PARSER_METHOD,
    },
    inputs: {
      ...(input.prepared.analysisProfile ? { analysisProfile: input.prepared.analysisProfile } : {}),
      speechSha256,
      promptInputsSha256,
      asrEvidenceSha256,
      intervalsUs: input.intervalsUs.map(interval => ({ ...interval })),
      frameTimesUs: input.frames.map(frame => frame.timeUs),
      frameSourcePtsUs: input.frames.map(frame => frame.sourcePtsUs),
      ...(input.imageGroupSizes ? { imageGroupSizes: input.imageGroupSizes } : {}),
      candidateUs: input.candidateUs,
    },
  };
  return { ...keyInput, key: hash(JSON.stringify(keyInput)) };
}

async function assertProvider(runtime: LunaBoundaryStageRuntime): Promise<void> {
  if (runtime.provider.supportsImageInput === false) {
    throw new StageFailure('unsupported_image_input', '当前提供方不支持 Luna 所需的图片输入，未自动切换模型');
  }
  if (!runtime.assertProvider) return;
  try {
    await runtime.assertProvider();
  } catch (error) {
    throw new StageFailure('provider_changed',
      `提供方、模型或运行方式已变化，停止调用：${error instanceof Error ? error.message : String(error)}`);
  }
}

function movedMissing(frame: LunaPreparedFrame, reason: string, fromFrameId: string | null = null,
  timeGapUs: number | null = null): LunaMotionEvidence {
  const absent: LunaMotionMeasurement = {
    reliable: false,
    trackedPoints: 0,
    inlierRatio: null,
    dxPercentWidth: null,
    dyPercentHeight: null,
    rotationDeg: null,
    scalePercent: null,
    medianResidualPx: null,
    missingReason: reason,
  };
  return { ...absent, frameId: frame.frameId, fromFrameId, timeGapUs };
}

async function motionEvidence(frames: readonly LunaSelectedFrame[], fileByFrame: ReadonlyMap<string, string>,
  signal?: AbortSignal): Promise<LunaMotionEvidence[]> {
  const output: LunaMotionEvidence[] = [];
  for (let index = 0; index < frames.length; index += 1) {
    signal?.throwIfAborted();
    const frame = frames[index];
    if (index === 0) {
      output.push(movedMissing(frame, '本段密集窗口没有前一张图，运动证据缺失'));
      continue;
    }
    const previous = frames[index - 1];
    const gapUs = frame.timeUs - previous.timeUs;
    if (gapUs <= 0 || gapUs > MOTION_MAX_GAP_US) {
      output.push(movedMissing(frame, '相邻密集窗口不连续，运动证据缺失', previous.frameId, gapUs));
      continue;
    }
    const previousFile = fileByFrame.get(previous.frameId);
    const currentFile = fileByFrame.get(frame.frameId);
    const measurement = previousFile && currentFile
      ? await estimateLunaMotionFromJpeg(previousFile, currentFile)
      : movedMissing(frame, '密集帧文件缺失，运动证据不可用');
    signal?.throwIfAborted();
    output.push({
      ...measurement,
      frameId: frame.frameId,
      fromFrameId: previous.frameId,
      timeGapUs: gapUs,
    });
  }
  return output;
}

export function failedLunaEndpointStageFact(
  input: LunaEndpointStageInput, provider: LunaProviderSnapshot, error: unknown,
  request: LunaStageRequestEvidence | null = null, cacheIdentity: LunaStageCacheIdentity | null = null,
  response: LunaStageResponseEvidence | null = null,
): LunaEndpointStageFact {
  return {
    stage: input.edge === 'head' ? 'head_review' : 'end_review',
    edge: input.edge,
    method: LUNA_ENDPOINT_METHOD,
    status: 'failed',
    timing: input.prepared.timing,
    provider,
    candidateUs: input.candidateUs,
    inspectedIntervalsUs: [],
    windowUs: null,
    evidence: null,
    motion: [],
    request,
    response,
    warnings: [],
    corrections: [],
    failure: stageFailure(error, 'provider_failed'),
    cacheIdentity,
  };
}

export function createLunaBoundaryStages(runtime: LunaBoundaryStageRuntime): LunaBoundaryStages {
  const provider = normalizedProvider(runtime.provider, runtime);

  const failedCoarse = (prepared: LunaPreparedVideo, error: unknown,
    request: LunaStageRequestEvidence | null, cacheIdentity: LunaStageCacheIdentity | null,
    response: { raw: unknown; metadata: LunaResponseMetadata } | null = null): LunaCoarseStageFact => ({
    stage: 'coarse',
    method: LUNA_COARSE_METHOD,
    status: 'failed',
    timing: prepared.timing,
    provider,
    evidence: null,
    request,
    response,
    warnings: [],
    corrections: [],
    failure: stageFailure(error, 'provider_failed'),
    cacheIdentity,
  });

  return {
    provider,
    maxImages: provider.capacity.imageLimit,
    maxEncodedBytes: provider.capacity.encodedByteLimit,
    schedulesCoarseRequests: true,
    prepareVideo: async input => prepareLunaVideo(input),

    locateCoarse: async input => {
      let identity: LunaStageCacheIdentity | null = null;
      type WindowTrace = NonNullable<LunaCoarseStageFact['windows']>[number];
      const windows: WindowTrace[] = [];
      const pending = new Set<Promise<void>>();
      const cancelWindows = new AbortController();
      const windowSignal = input.signal
        ? AbortSignal.any([input.signal, cancelWindows.signal]) : cancelWindows.signal;
      const failed: { window?: WindowTrace } = {};
      let windowed = false;
      const directory = path.join(input.cacheDir, 'luna-coarse');
      try {
        windowSignal.throwIfAborted();
        await assertProvider(runtime);
        assertSourceUnchanged(input.prepared);
        const durationUs = input.prepared.timing.durationUs;
        const frames = lunaCoarseSamples(input.prepared.frames, durationUs);
        if (!frames.length) {
          throw new StageFailure('frame_extraction_failed', 'Luna 粗定位没有可抽取的画面');
        }
        const { imageLimit, encodedByteLimit } = provider.capacity;
        const groupSize = Math.ceil(frames.length / Math.ceil(frames.length / imageLimit));
        const makeIdentity = (windowed: boolean) => cacheIdentity({
          stage: 'coarse', prepared: input.prepared, projectTaskScope: input.projectTaskScope,
          contentFingerprint: input.contentFingerprint, provider,
          promptMethod: windowed ? LUNA_COARSE_WINDOW_PROMPT_METHOD : LUNA_COARSE_PROMPT_METHOD,
          motion: false, frames, intervalsUs: [{ startUs: 0, endUs: durationUs }],
          candidateUs: null, speechReference: input.speechReference,
          sourceName: input.sourceName, logicalCode: input.logicalCode,
          asrEvidenceIdentityJson: input.asrEvidenceIdentityJson, asrCleaningMethod: input.asrCleaningMethod,
        });
        const readCache = async (key: LunaStageCacheIdentity) => {
          const cached = await runtime.loadStage?.(key);
          if (cached?.stage !== 'coarse' || !lunaStageFactReusable(cached)
            || cached.cacheIdentity?.key !== key.key || cached.cacheIdentity.method !== key.method) return null;
          windowSignal.throwIfAborted();
          assertSourceUnchanged(input.prepared);
          return { ...cached, cacheIdentity: key };
        };
        windowed = frames.length > groupSize;
        identity = makeIdentity(windowed);
        const cached = await readCache(identity);
        if (cached) return cached;

        const observations: LunaParsedCoarseResponse[] = [];
        let nextWindow = 0;
        for (let offset = 0; offset < frames.length; offset += groupSize) {
          if (pending.size >= MAX_PENDING_COARSE_WINDOWS) await Promise.race(pending);
          windowSignal.throwIfAborted();
          const group = frames.slice(offset, offset + groupSize);
          let batches: Array<Array<{ frame: LunaSelectedFrame; file: string; encodedBytes: number }>>;
          try {
            const files = await extractFrames({
              filePath: input.prepared.source.path,
              frames: group,
              directory: frames.length > groupSize ? path.join(directory, String(offset)) : directory,
              signal: windowSignal,
            });
            batches = splitCoarseImages(group.map((frame, index) => ({
              frame, file: files[index], encodedBytes: fs.statSync(files[index]).size,
            })), encodedByteLimit);
          } catch (error) {
            windowSignal.throwIfAborted();
            const startUs = offset === 0 ? 0 : frames[offset].timeUs;
            const endUs = frames[offset + group.length]?.timeUs ?? durationUs;
            const failure = stageFailure(error, 'frame_extraction_failed');
            throw new StageFailure(failure.code,
              `Luna 粗定位 ${startUs / 1_000_000}–${endUs / 1_000_000} 秒：${failure.message}`);
          }
          if (!windowed && batches.length > 1) {
            windowed = true;
            identity = makeIdentity(true);
            const cachedWindowed = await readCache(identity);
            if (cachedWindowed) return cachedWindowed;
          }
          let batchOffset = offset;
          for (const batch of batches) {
            if (pending.size >= MAX_PENDING_COARSE_WINDOWS) await Promise.race(pending);
            windowSignal.throwIfAborted();
            const windowIndex = nextWindow++;
            const span = {
              startUs: batchOffset === 0 ? 0 : frames[batchOffset].timeUs,
              endUs: frames[batchOffset + batch.length]?.timeUs ?? durationUs,
            };
            batchOffset += batch.length;
            const promptFrames = batch.map(image => image.frame);
            const userPrompt = buildLunaCoarsePrompt({
              durationUs,
              frames: promptFrames,
              windowUs: windowed ? span : undefined,
              speechReference: input.speechReference,
              sourceName: input.sourceName,
              logicalCode: input.logicalCode,
            });
            const promptMethod = identity.methods.prompt;
            const failWindow = (error: unknown) => {
              if (windowSignal.aborted) return;
              failed.window = windows[windowIndex];
              const failure = stageFailure(error, 'provider_failed');
              cancelWindows.abort(windowed ? new StageFailure(failure.code,
                `Luna 粗定位 ${span.startUs / 1_000_000}–${span.endUs / 1_000_000} 秒：${failure.message}`) : error);
            };
            const complete = async (requestSignal: AbortSignal) => {
              const signal = requestSignal === windowSignal ? windowSignal
                : AbortSignal.any([requestSignal, windowSignal]);
              signal.throwIfAborted();
              let images: PackagedImage[];
              let trace: WindowTrace;
              try {
                // Queued windows keep file paths and sizes only. Read each batch after its permit.
                images = packageImages(promptFrames, batch.map(image => image.file), signal);
                trace = windows[windowIndex] ??= {
                  request: requestEvidence({
                    method: promptMethod, systemPrompt: LUNA_BOUNDARY_SYSTEM_PROMPT, userPrompt,
                    images, intervalsUs: [span], provider,
                  }),
                  response: null,
                };
                enforceBudget(trace.request.budget);
                await assertProvider(runtime);
                signal.throwIfAborted();
                assertSourceUnchanged(input.prepared);
              } catch (error) {
                if (!signal.aborted) failWindow(error);
                throw error;
              }
              const completion = await runtime.complete({
                stage: 'coarse',
                systemPrompt: trace.request.systemPrompt,
                userPrompt,
                temperature: TEMPERATURE,
                maxTokens: outputTokenBudget(provider),
                images: images.map((image, index) => ({
                  mimeType: 'image/jpeg' as const,
                  imageBase64: image.buffer.toString('base64'),
                  label: trace.request.images[index].label,
                })),
                signal,
                preserveImageBytes: true,
              });
              signal.throwIfAborted();
              try {
                trace.response = { raw: completion.raw, metadata: responseMetadata(completion.metadata, provider) };
                assertResponseIdentity(trace.response.metadata, provider);
                assertSourceUnchanged(input.prepared);
                const parsed = parseLunaCoarseResponse(completion.raw, {
                  durationUs, frames: promptFrames, windowUs: windowed ? span : undefined,
                });
                if (parsed.failure) throw new StageFailure(parsed.failure.code, parsed.failure.message);
                return parsed;
              } catch (error) {
                failWindow(error);
                throw error;
              }
            };
            const runWindow = async () => {
              try {
                const parsed = await waitForLunaStage(input.callRequest
                  ? input.callRequest(complete, windowSignal, failWindow)
                  : complete(windowSignal), windowSignal);
                windowSignal.throwIfAborted();
                observations[windowIndex] = parsed;
              } catch (error) {
                failWindow(error);
              }
            };
            const running = runWindow().finally(() => pending.delete(running));
            pending.add(running);
          }
        }
        await Promise.all(pending);
        windowSignal.throwIfAborted();
        assertSourceUnchanged(input.prepared);
        const parsed = windowed ? mergeCoarseWindows(observations) : observations[0];
        return {
          stage: 'coarse',
          method: LUNA_COARSE_METHOD,
          status: parsed.status,
          timing: input.prepared.timing,
          provider,
          evidence: parsed.evidence,
          request: windowed ? null : windows[0].request,
          response: windowed ? null : windows[0].response,
          ...(windowed ? { windows } : {}),
          warnings: parsed.warnings,
          corrections: parsed.corrections,
          failure: parsed.failure,
          cacheIdentity: identity,
        };
      } catch (error) {
        cancelWindows.abort(error);
        await Promise.all(pending);
        const cause = windowSignal.reason;
        if (isAbort(cause) || (input.signal?.aborted && cause === input.signal.reason)) {
          fs.rmSync(directory, { recursive: true, force: true });
          throw cause;
        }
        const trace = failed.window;
        return {
          ...failedCoarse(input.prepared, cause, trace?.request ?? null, identity, trace?.response ?? null),
          ...(windowed && windows.length ? { windows: windows.filter(Boolean) } : {}),
        };
      }
    },

    reviewEndpoint: async input => {
      let request: LunaStageRequestEvidence | null = null;
      let identity: LunaStageCacheIdentity | null = null;
      let response: { raw: unknown; metadata: LunaResponseMetadata } | null = null;
      const directory = path.join(input.cacheDir, input.edge === 'head' ? 'luna-review-head' : 'luna-review-tail');
      let intervals: LunaRangeUs[] = [];
      try {
        input.signal?.throwIfAborted();
        await assertProvider(runtime);
        assertSourceUnchanged(input.prepared);
        const durationUs = input.prepared.timing.durationUs;
        intervals = lunaBoundaryReviewIntervals(durationUs, input.candidateUs, input.edge);
        if (!intervals.length) throw new StageFailure('invalid_time', '端点复核窗口为空');
        const reviewInput = {
          denseFrames: input.prepared.frames,
          coarseFrames: lunaCoarseSamples(input.prepared.frames, durationUs),
          durationUs,
        };
        let selection = lunaReviewFrameSelection({ ...reviewInput, intervals });
        if (selection.frames.length > provider.capacity.imageLimit) {
          const exactIntervals = lunaBoundaryReviewIntervals(durationUs, input.candidateUs, input.edge, false);
          const exactSelection = lunaReviewFrameSelection({ ...reviewInput, intervals: exactIntervals, exactWindows: true });
          if (exactSelection.frames.length && exactSelection.frames.length < selection.frames.length) {
            intervals = exactIntervals;
            selection = exactSelection;
          }
        }
        if (!selection.frames.length) throw new StageFailure('missing_evidence', '端点复核没有可提供的画面证据');
        let imageGroups: ReviewImageGroup[] | undefined;
        if (selection.frames.length > provider.capacity.imageLimit) {
          if (provider.capacity.providerDeclaredImageLimit !== null) {
            imageGroups = pairReviewFrames(selection.frames, intervals, provider.capacity.imageLimit) ?? undefined;
          }
          if (!imageGroups) {
            throw new StageFailure('capacity_exceeded',
              `端点复核需要 ${selection.frames.length} 张图，超过 ${provider.capacity.imageLimit} 张容量；不截掉末尾或降低采样率`);
          }
        }
        const cacheInput: Parameters<typeof cacheIdentity>[0] = {
          stage: input.edge === 'head' ? 'start_review' : 'end_review',
          prepared: input.prepared,
          projectTaskScope: input.projectTaskScope,
          contentFingerprint: input.contentFingerprint,
          provider,
          promptMethod: LUNA_ENDPOINT_PROMPT_METHOD,
          motion: true,
          frames: selection.frames,
          imageGroupSizes: imageGroups?.map(group => group.length),
          intervalsUs: intervals,
          candidateUs: input.candidateUs,
          reviewRequestId: input.reviewRequestId,
          speechReference: input.speechReference,
          sourceName: input.sourceName,
          logicalCode: input.logicalCode,
          asrEvidenceIdentityJson: input.asrEvidenceIdentityJson,
          asrCleaningMethod: input.asrCleaningMethod,
        };
        identity = cacheIdentity(cacheInput);
        if (runtime.loadStage) {
          const expectedStage = input.edge === 'head' ? 'head_review' : 'end_review';
          for (const promptMethod of LUNA_ENDPOINT_CACHE_PROMPT_METHODS) {
            const expected = promptMethod === LUNA_ENDPOINT_PROMPT_METHOD
              ? identity : cacheIdentity({ ...cacheInput, promptMethod, imageGroupSizes: undefined });
            const cached = await runtime.loadStage(expected);
            if (!cached || cached.stage !== expectedStage || !lunaStageFactReusable(cached)
              || cached.method !== LUNA_ENDPOINT_METHOD || cached.cacheIdentity?.key !== expected.key
              || cached.cacheIdentity.method !== expected.method) continue;
            input.signal?.throwIfAborted();
            assertSourceUnchanged(input.prepared);
            return { ...cached, cacheIdentity: expected };
          }
        }
        const files = await extractFrames({
          filePath: input.prepared.source.path, frames: selection.frames, directory, signal: input.signal,
          tailSeekTimeBase: input.edge === 'tail' ? input.prepared.timing.timeBase : null,
        });
        const images = packageImages(selection.frames, files, input.signal);
        const fileByFrame = new Map(images.map(image => [image.frame.frameId, image.file]));
        const motion = await motionEvidence(selection.denseFrames, fileByFrame, input.signal);
        input.signal?.throwIfAborted();
        assertSourceUnchanged(input.prepared);
        const promptFrames = images.map(image => ({
          ...image.frame,
          contextOnly: image.frame.contextOnly,
        }));
        const labels = lunaPromptImageLabels(promptFrames);
        const submittedImages = imageGroups && await composeReviewImages(imageGroups, images, labels, input.signal);
        const userPrompt = buildLunaEndpointPrompt({
          edge: input.edge,
          durationUs: input.prepared.timing.durationUs,
          intervalsUs: intervals,
          frames: promptFrames,
          motion,
          pairedImages: Boolean(imageGroups),
          speechReference: input.speechReference,
          sourceName: input.sourceName,
          logicalCode: input.logicalCode,
        });
        request = requestEvidence({
          method: LUNA_ENDPOINT_PROMPT_METHOD,
          systemPrompt: LUNA_BOUNDARY_SYSTEM_PROMPT,
          userPrompt,
          images,
          submittedImages,
          intervalsUs: intervals,
          provider,
        });
        enforceBudget(request.budget);
        await assertProvider(runtime);
        input.signal?.throwIfAborted();
        const completion = await runtime.complete({
          stage: input.edge === 'head' ? 'head_review' : 'end_review',
          systemPrompt: request.systemPrompt,
          userPrompt: request.userPrompt,
          temperature: TEMPERATURE,
          maxTokens: outputTokenBudget(provider),
          images: (submittedImages ?? images).map((image, index) => ({
            mimeType: 'image/jpeg' as const,
            imageBase64: image.buffer.toString('base64'),
            label: submittedImages?.[index].label ?? labels[index],
          })),
          signal: input.signal,
          preserveImageBytes: true,
        });
        input.signal?.throwIfAborted();
        response = { raw: completion.raw, metadata: responseMetadata(completion.metadata, provider) };
        assertResponseIdentity(response.metadata, provider);
        assertSourceUnchanged(input.prepared);
        const parsed = parseLunaEndpointResponse(completion.raw, {
          edge: input.edge,
          durationUs: input.prepared.timing.durationUs,
          frames: promptFrames,
          intervalsUs: intervals,
        });
        return {
          stage: input.edge === 'head' ? 'head_review' : 'end_review',
          edge: input.edge,
          method: LUNA_ENDPOINT_METHOD,
          status: parsed.status,
          timing: input.prepared.timing,
          provider,
          candidateUs: input.candidateUs,
          inspectedIntervalsUs: intervals,
          windowUs: intervals.length ? {
            startUs: intervals[0].startUs, endUs: intervals.at(-1)!.endUs,
          } : null,
          evidence: parsed.evidence,
          motion,
          request,
          response,
          warnings: parsed.warnings,
          corrections: parsed.corrections,
          failure: parsed.failure,
          cacheIdentity: identity,
        };
      } catch (error) {
        if (isAbort(error)) {
          fs.rmSync(directory, { recursive: true, force: true });
          throw error;
        }
        const failed = failedLunaEndpointStageFact(input, provider, error, request, identity, response);
        failed.inspectedIntervalsUs = intervals;
        failed.windowUs = intervals.length ? {
          startUs: intervals[0].startUs, endUs: intervals.at(-1)!.endUs,
        } : null;
        return failed;
      }
    },
  };
}

/** Resolve the existing configured vision provider without permitting an implicit model fallback. */
export async function resolveLunaBoundaryStages(providerId: string,
  options: {
    maxImages?: number;
    maxEncodedBytes?: number;
    loadStage?: LunaBoundaryStageRuntime['loadStage'];
  } = {}): Promise<LunaBoundaryStages> {
  const { completeJson, getProviderMeta } = await import('../../script-providers/index.ts');
  const { listVideoContentModels } = await import('../adapters/video-analysis.ts');
  const selected = (await listVideoContentModels()).find(item => item.id === providerId);
  if (!selected) throw new Error('请选择已配置并支持画面理解的模型');
  const executionScope = getProviderMeta(providerId)?.executionScope ?? 'unknown';
  // 公司网关视觉模型按模型名查表声明动作分析图片容量；未声明时交回保守兜底。
  const companyActionImageLimit = declaredVisionActionImageLimit({ model: selected.model, executionScope });
  const assertSameProvider = async () => {
    const current = (await listVideoContentModels()).find(item => item.id === providerId);
    if (!current || current.model !== selected.model
      || getProviderMeta(providerId)?.executionScope !== executionScope) {
      throw new Error('画面分析模型或运行方式已变化');
    }
  };
  return createLunaBoundaryStages({
    provider: {
      id: selected.id,
      name: selected.name,
      model: selected.model,
      executionScope,
      supportsImageInput: true,
      maxTokens: getProviderMeta(providerId)?.maxTokens ?? null,
      imageLimit: companyActionImageLimit,
    },
    maxImages: options.maxImages,
    maxEncodedBytes: options.maxEncodedBytes,
    loadStage: options.loadStage,
    assertProvider: assertSameProvider,
    complete: async request => {
      let metadata: LunaResponseMetadata = {
        requestedModel: selected.model,
        responseModel: null,
        httpStatus: null,
        requestId: null,
      };
      const raw = await completeJson({
        providerId: selected.id,
        model: selected.model,
        systemPrompt: request.systemPrompt,
        userPrompt: request.userPrompt,
        temperature: request.temperature,
        maxTokens: request.maxTokens,
        images: request.images,
        preserveImageBytes: request.preserveImageBytes,
        signal: request.signal,
        usageContext: { enabled: true },
        onResponseMetadata: value => { metadata = { ...metadata, ...value }; },
      });
      return { raw, metadata };
    },
  });
}
