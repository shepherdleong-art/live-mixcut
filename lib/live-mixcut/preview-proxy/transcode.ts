import fs from 'node:fs/promises';
import { resolveFfmpegPathAsync, runFfmpeg } from '../../ffmpeg.ts';
import { processLifecycle } from '../../process-lifecycle.ts';
import { BATCH_PROXY_LONG_EDGE, BATCH_PROXY_SHORT_EDGE } from './batch-size.ts';

export interface PreviewProxyTranscodeRequest {
  assetId: string;
  sourcePath: string;
  /** The caller owns this temporary path and publishes a successful result. */
  temporaryPath: string;
  profile: { cpuFilter: string; cpuCrf: number; hardware?: 'cuda' };
  media?: { width: number; height: number; codedWidth?: number; codedHeight?: number; rotation?: number;
    videoCodec?: string; pixelFormat?: string; colorSpace?: string; fps?: number; averageFps?: number };
  validateSource?: () => void | Promise<void>;
}

interface PreviewProxyTranscodeOptions {
  signal?: AbortSignal;
  timeoutMs: number;
  onProgressSec?: (outTimeSec: number) => void;
}

type Encoder = 'h264_nvenc' | 'libx264';
type Decode = 'CUDA' | 'CPU';
type Mode = 'cuda' | 'upload' | 'nvenc' | 'cpu';

const NVENC_ARGS = ['-c:v', 'h264_nvenc', '-preset', 'p4', '-profile:v', 'high', '-rc', 'vbr', '-cq', '36', '-b:v', '0', '-forced-idr', '1'];
// Batch analysis pairs frames by PTS. Keep VFR gaps even after a fallback to libx264.
const BATCH_TIMING_ARGS = ['-enc_time_base:v', 'demux', '-fps_mode', 'passthrough'];
export const PREVIEW_PROXY_KEYFRAME_INTERVAL_SEC = 0.5;
const PREVIEW_PROXY_KEYFRAME_ARGS = ['-force_key_frames', `expr:gte(t,n_forced*${PREVIEW_PROXY_KEYFRAME_INTERVAL_SEC})`];
const PROBE_LIMIT_MS = 10_000;
const PROBE_SUCCESS_MS = 5 * 60_000;
const PROBE_FAILURE_MS = 60_000;

interface Capability {
  available: boolean;
  softwareScaleOnly?: boolean;
  observation: number;
  expiresAt: number;
  reason?: string;
}

const FAULTS = [
  ['disk', /\b(?:ENOSPC|EDQUOT)\b|no space|disk (?:is )?full|disk quota exceeded|空间不足/i],
  ['source', /error (?:opening input|reading (?:input|packet)|during demuxing)|demuxing failed|input\/output error.+(?:input|demux)|原片.+(?:不可读|离线|变化)/i],
  ['permissions', /\b(?:EACCES|EPERM|EROFS)\b|permission denied|operation not permitted|access is denied|read-only file system|只读|拒绝访问/i],
  ['output', /error (?:writing (?:trailer|header|packet|output)|muxing a packet|submitting a packet to the muxer|closing (?:the )?file)|av_interleaved_write_frame|unable to re-open.+output file/i],
  ['nvenc-device', /openencodesession(?:ex)? failed|nv_enc_err_(?:no_encode_device|unsupported_device|invalid_device|device_not_exist|out_of_memory|encoder_busy)|no (?:nvenc )?capable devices found|too many (?:concurrent )?(?:encoding |nvenc )?sessions|driver does not support the required nvenc api version|minimum required nvidia driver|cannot load (?:libcuda|nvcuda|libnvidia-encode|nvencodeapi)|cuda_error_(?:no_device|device_unavailable|device_lost)|(?:nvenc|initializeencoder).*(?:session (?:limit|exhausted)|device (?:lost|unavailable)|driver mismatch|out of memory)/i],
  ['nvenc-input', /nv_enc_err_(?:invalid_param|unsupported_param)|initializeencoder failed:\s*(?:invalid param|unsupported param)|nvenc.*(?:invalid (?:param|width|height|dimensions)|unsupported (?:param|size|resolution|pixel format|pix_fmt)|(?:width|height|dimensions).*(?:not supported|out of range|exceed|minimum|maximum)|10 bit encode not supported)/i],
  ['cuda-input', /failed setup for format cuda|could not find matching device for native hwaccel|(?:hardware|hwaccel|nvdec|cuvid).*(?:not support|unsupported|lacking|required capabilities|initiali[sz].*failed)|cuda_error_(?:not_supported|invalid_value|out_of_memory)|(?:scale_cuda|hwdownload|hwupload_cuda).*(?:failed|unsupported|not supported|invalid|error)|impossible to convert between the formats supported by the filter/i],
  ['filter', /no such filter:|error initializing (?:a )?(?:simple |complex )?filtergraph|filter not found/i],
] as const;

type Fault = (typeof FAULTS)[number][0] | 'unknown';

function observeAttempt(mode: Mode, request: PreviewProxyTranscodeRequest) {
  let trailing = '';
  let actualDecode: PreviewProxyTranscodeDiagnostic['actualDecode'] = '未确认';
  let actualScale: PreviewProxyTranscodeDiagnostic['actualScale'] = '未确认';
  let graphFormatSeen = false;
  let firstDiagnostic: string | undefined;
  let fault: { kind: Fault; detail: string; priority: number } | undefined;

  const paths = [request.sourcePath, request.temporaryPath].filter(Boolean).sort((a, b) => b.length - a.length);
  const withoutPaths = (text: string) => paths.reduce((line, file) => line.replaceAll(file, '<file>'), text);
  const observeLine = (raw: string) => {
    // FFmpeg formats container metadata as indented keys and blank-key continuation lines.
    if (/^\s*(?:Input #|Output #|Metadata:)|^ {4,}[^:\r\n]*: /.test(raw)) return;
    const line = withoutPaths(raw);
    const graphFormat = /^\[(?:graph -?\d+ input from stream \d+:\d+|graph_-?\d+_in_\d+_\d+) @ (?:0x)?[\da-f]+\][^\r\n]*?\bpixfmt:\s*(\w+)/i.exec(line)?.[1];
    if (graphFormat) {
      graphFormatSeen = true;
      actualDecode = graphFormat.toLowerCase() === 'cuda' ? 'CUDA' : 'CPU';
    } else if (!graphFormatSeen && /^\[[\w-]+ @ (?:0x)?[\da-f]+\]\s+(?:format cuda chosen by get_format\b|using hardware decoding \(cuda\))/i.test(line)) {
      actualDecode = 'CUDA';
    }
    const scale = /^\[Parsed_(scale_cuda|scale)_\d+ @ [\da-fx]+\].* -> w:\d+ h:\d+/i.exec(line);
    if (scale) actualScale = scale[1] === 'scale_cuda' ? 'CUDA' : 'CPU';
    const detail = raw.trim().slice(0, 360);
    if (!firstDiagnostic && /error|failed|could not|invalid|missing|not found|refused|unsupported/i.test(line)) firstDiagnostic = detail;
    for (const [priority, [kind, pattern]] of FAULTS.entries()) {
      if ((kind === 'cuda-input' && mode !== 'cuda' && mode !== 'upload') || (kind.startsWith('nvenc-') && mode === 'cpu')) continue;
      if ((fault === undefined || priority < fault.priority) && pattern.test(line)) fault = { kind, detail, priority };
    }
  };

  return {
    onStderrChunk(text: string) {
      const lines = (trailing + text).split(/[\r\n]+/);
      trailing = lines.pop()?.slice(-8_000) ?? '';
      for (const line of lines) observeLine(line);
    },
    finish(error?: unknown) {
      if (trailing) observeLine(trailing);
      if (error !== undefined) {
        const stderr = errorText(error).replace(/^ffmpeg exited with code \S+: /, '');
        for (const line of stderr.split(/[\r\n]+/)) observeLine(line);
      }
      const detail = fault?.detail ?? firstDiagnostic ?? (error === undefined ? '' : errorText(error).slice(0, 360));
      return {
        actualDecode, actualScale,
        kind: fault?.kind ?? ('unknown' as const),
        detail,
        publicDetail: withoutPaths(detail),
      };
    },
  };
}

function encodingFailure(kind: Fault, detail: string, cause: unknown): Error {
  switch (kind) {
    case 'disk': return new Error('目标磁盘空间不足，预览代理未生成；清理空间后可单条重试', { cause });
    case 'source': return new Error('原片不可读或已离线，无法生成预览代理', { cause });
    case 'permissions': return new Error('目标目录只读或没有写入权限，预览代理未生成；恢复权限后可单条重试', { cause });
    case 'output': return new Error('代理 MP4 写入或收尾失败', { cause });
    case 'filter': return new Error(`视频滤镜初始化失败（${detail}）`, { cause });
    default: return new Error(detail || '预览代理转码失败', { cause });
  }
}

function cudaFilter(media: PreviewProxyTranscodeRequest['media']): { filter: string; rotate: boolean } | undefined {
  if (!media) return;
  const { width, height, codedWidth, codedHeight, rotation } = media;
  if (codedWidth === undefined || codedHeight === undefined || rotation === undefined || !Number.isInteger(rotation / 90)) return;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 2 || height < 2) return;
  const angle = ((rotation % 360) + 360) % 360;
  const swap = angle === 90 || angle === 270;
  if (width !== (swap ? codedHeight : codedWidth) || height !== (swap ? codedWidth : codedHeight)) return;

  const landscape = width > height;
  const maxWidth = landscape ? BATCH_PROXY_LONG_EDGE : BATCH_PROXY_SHORT_EDGE;
  const maxHeight = landscape ? BATCH_PROXY_SHORT_EDGE : BATCH_PROXY_LONG_EDGE;
  const factor = Math.min(1, maxWidth / width, maxHeight / height);
  // Match scale's force_original_aspect_ratio=decrease:force_divisible_by=2.
  const even = (size: number) => Math.max(2, Math.min(size - size % 2, Math.round(size * factor / 2) * 2));
  const scaledWidth = even(width);
  const scaledHeight = even(height);
  const filter = `scale_cuda=${swap ? scaledHeight : scaledWidth}:${swap ? scaledWidth : scaledHeight}:format=nv12`;
  if (angle === 0) return { filter, rotate: false };
  const rotate = angle === 90 ? 'transpose=cclock' : angle === 270 ? 'transpose=clock' : 'hflip,vflip';
  return { filter: `${filter},hwdownload,format=nv12,${rotate},format=yuv420p`, rotate: true };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function cancelled(cause?: unknown): Error {
  const error = new Error('预览代理生成已取消', { cause });
  error.name = 'AbortError';
  return error;
}

function timedOut(timeoutMs: number, cause?: unknown): Error {
  const error = new Error(`预览代理转码超时（${timeoutMs}ms）`, { cause });
  error.name = 'TimeoutError';
  return error;
}

export interface PreviewProxyTranscodeDiagnostic {
  assetId: string;
  requestedDecode: Decode;
  actualDecode: Decode | '未确认';
  actualScale: Decode | '未确认';
  encoder: Encoder | null;
  attempts: number;
  fallbackReasons: string[];
  failure?: string;
}

export function createPreviewProxyTranscodeRunner(deps: {
  // Opt in only for comparison runs. Issue 06 found no repeatable batch speedup.
  enableCameraUpload?: boolean;
  run?: typeof runFfmpeg;
  resolvePath?: (options: Parameters<typeof resolveFfmpegPathAsync>[0]) => string | Promise<string>;
  now?: () => number;
  isShuttingDown?: () => boolean;
  log?: (diagnostic: PreviewProxyTranscodeDiagnostic) => void;
} = {}) {
  const run = deps.run ?? runFfmpeg;
  const resolvePath = deps.resolvePath ?? resolveFfmpegPathAsync;
  const now = deps.now ?? Date.now;
  const isShuttingDown = deps.isShuttingDown ?? (() => processLifecycle.shuttingDown);
  const log = deps.log ?? ((diagnostic) => console.info('[preview-proxy]', diagnostic));
  const capabilityByPath = new Map<string, Capability>();
  // Per binary, for the single measured camera class only.
  const encoderFailures = new Map<string, { reason: string; expiresAt: number }>();
  const cameraFallback = new Map<string, { mode: 'upload' | 'nvenc'; reason: string; expiresAt: number }>();
  let observation = 0;

  const capabilityResult = (available: boolean, reason?: string): Capability => ({
    available, reason, observation: ++observation, expiresAt: now() + (available ? PROBE_SUCCESS_MS : PROBE_FAILURE_MS),
  });

  return async function transcode(
    request: PreviewProxyTranscodeRequest, options: PreviewProxyTranscodeOptions,
  ): Promise<PreviewProxyTranscodeDiagnostic> {
    const deadline = now() + options.timeoutMs;
    const stopping = () => isShuttingDown() || options.signal?.aborted;
    const remaining = () => {
      if (stopping()) throw cancelled();
      const remainingMs = deadline - now();
      if (remainingMs <= 0) throw timedOut(options.timeoutMs);
      return remainingMs;
    };
    const diagnostic: PreviewProxyTranscodeDiagnostic = {
      assetId: request.assetId, requestedDecode: 'CPU', actualDecode: '未确认',
      actualScale: '未确认', encoder: null, attempts: 0, fallbackReasons: [],
    };
    let binaryPath: string | undefined;
    let pendingCapability: Capability | undefined;
    let attemptDetail = '';
    try {
      remaining();
      try {
        binaryPath = await resolvePath({ signal: options.signal, remainingMs: remaining });
      } catch (error) {
        if (error instanceof Error && error.name === 'TimeoutError') throw timedOut(options.timeoutMs, error);
        throw error;
      }
      remaining();
      const { profile } = request;
      let mode: Mode = 'cpu';
      const { media } = request;
      const cuda = cudaFilter(media);
      // 04 measured only this quarter-turn camera format. Always allow native decoding first.
      const candidate = cuda && media?.codedWidth === 3840 && media.codedHeight === 2160
        && media.rotation === 90 && media.videoCodec === 'h264' && media.pixelFormat === 'yuv422p10le'
        && media.colorSpace === 'bt709' && media.fps === 50 && media.averageFps === 50;
      if (profile.hardware === 'cuda' && process.env.CREATIVE_STUDIO_PREVIEW_PROXY_ENCODER !== 'cpu') {
        let capability = capabilityByPath.get(binaryPath);
        if (!capability || capability.expiresAt <= now()) {
          try {
            const timeoutMs = Math.min(PROBE_LIMIT_MS, remaining());
            await run([
              '-hide_banner', '-nostdin', '-loglevel', 'error',
              '-init_hw_device', 'cuda=probe', '-filter_hw_device', 'probe',
              '-f', 'lavfi', '-display_rotation', '0', '-i', 'color=size=320x240:rate=1',
              '-vf', 'format=nv12,hwupload,scale_cuda=256:256:format=nv12', '-frames:v', '1', '-an',
              ...NVENC_ARGS, ...BATCH_TIMING_ARGS, '-f', 'null', '-',
            ], { binaryPath, timeoutMs, signal: options.signal });
            remaining();
            pendingCapability = capabilityResult(true);
          } catch (error) {
            if (error instanceof Error && error.name === 'AbortError') throw error;
            remaining();
            const detail = errorText(error);
            // Failure of the combined probe need not mean the encoder is missing.
            const filterOnly = /no such filter|filter not found|impossible to convert|(?:scale_cuda|hwupload).*?(?:fail|unsupported|invalid)/i.test(detail);
            pendingCapability = {
              ...capabilityResult(filterOnly, `NVENC / scale_cuda 探测失败：${detail}`),
              softwareScaleOnly: filterOnly,
            };
          }
          capability = pendingCapability;
        }
        if (capability.softwareScaleOnly) {
          mode = 'nvenc';
          diagnostic.fallbackReasons.push(capability.reason!);
        } else if (capability.available) {
          mode = cuda ? 'cuda' : 'nvenc';
          const cached = candidate && cameraFallback.get(binaryPath);
          if (cached && cached.expiresAt > now()) {
            mode = cached.mode;
            diagnostic.fallbackReasons.push(cached.reason);
          }
          if (!cuda) diagnostic.fallbackReasons.push('原片尺寸或显示方向需要 FFmpeg 自动处理，使用 CPU 解码');
        } else if (capability.reason) diagnostic.fallbackReasons.push(capability.reason);
      }

      for (;;) {
        remaining();
        await request.validateSource?.();
        const inputKey = media && JSON.stringify([binaryPath, mode, profile.cpuFilter, profile.cpuCrf,
          media.width, media.height, media.codedWidth, media.codedHeight, media.rotation,
          media.videoCodec, media.pixelFormat, media.colorSpace, media.fps, media.averageFps]);
        const failed = inputKey && encoderFailures.get(inputKey);
        if (failed && failed.expiresAt > now()) {
          diagnostic.fallbackReasons.push(failed.reason);
          mode = 'cpu';
        }
        const useCuda = mode === 'cuda' && cuda;
        const gpuFilter = mode === 'upload' && cuda
          ? { ...cuda, filter: 'format=nv12,hwupload_cuda,' + cuda.filter } : useCuda;
        const encoder = mode === 'cpu' ? 'libx264' : 'h264_nvenc';
        const args = [
          '-hide_banner', '-nostdin', '-loglevel', 'verbose', '-y',
          ...(options.onProgressSec ? ['-progress', 'pipe:1', '-nostats'] : []),
          ...(useCuda ? ['-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda'] : []),
          ...(gpuFilter && gpuFilter.rotate ? ['-display_rotation', '0'] : []),
          '-i', request.sourcePath, '-map', '0:v:0', '-map', '0:a?',
          '-vf', gpuFilter ? gpuFilter.filter : profile.cpuFilter,
          ...(encoder === 'libx264' ? ['-c:v', encoder, '-preset', 'veryfast', '-crf', String(profile.cpuCrf)] : NVENC_ARGS),
          ...PREVIEW_PROXY_KEYFRAME_ARGS,
          ...(profile.hardware === 'cuda' ? BATCH_TIMING_ARGS : []),
          ...(!gpuFilter || gpuFilter.rotate ? ['-pix_fmt', 'yuv420p'] : []),
          '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', '-f', 'mp4', request.temporaryPath,
        ];
        const timeoutMs = remaining();
        const feedback = observeAttempt(mode, request);
        if (diagnostic.attempts++ === 0) diagnostic.requestedDecode = useCuda ? 'CUDA' : 'CPU';
        diagnostic.encoder = encoder;
        try {
          options.onProgressSec?.(0);
          await run(args, { binaryPath, timeoutMs, signal: options.signal, onStderrChunk: feedback.onStderrChunk,
            onProgressSec: options.onProgressSec });
        } catch (error) {
          const result = feedback.finish(error);
          diagnostic.actualDecode = result.actualDecode;
          diagnostic.actualScale = result.actualScale;
          attemptDetail = result.detail;
          if (error instanceof Error && error.name === 'AbortError') throw error;
          if (error instanceof Error && error.name === 'TimeoutError') throw timedOut(options.timeoutMs, error);
          remaining();
          // A changed source takes precedence over an encoder error and must never be retried.
          await request.validateSource?.();
          remaining();
          const gpuFilterFailure = result.kind === 'filter'
            && (mode === 'upload' || (mode === 'cuda' && /scale_cuda|hwdownload/i.test(result.detail)));
          if (result.kind === 'cuda-input' || gpuFilterFailure) {
            mode = deps.enableCameraUpload && candidate && mode === 'cuda' && !gpuFilterFailure ? 'upload' : 'nvenc';
            if (candidate) {
              cameraFallback.set(binaryPath, { mode, reason: result.publicDetail, expiresAt: now() + PROBE_FAILURE_MS });
            }
          } else if (result.kind === 'nvenc-input' || result.kind === 'nvenc-device') {
            mode = 'cpu';
            if (result.kind === 'nvenc-input' && inputKey) {
              const time = now();
              for (const [key, entry] of encoderFailures) {
                if (entry.expiresAt <= time) encoderFailures.delete(key);
              }
              encoderFailures.set(inputKey, { reason: result.publicDetail, expiresAt: time + PROBE_FAILURE_MS });
            }
            if (result.kind === 'nvenc-device') {
              pendingCapability = capabilityResult(false, `NVENC 设备或会话不可用：${result.detail}`);
            }
          } else {
            throw encodingFailure(result.kind, result.publicDetail, error);
          }
          diagnostic.fallbackReasons.push(result.detail);
          await fs.rm(request.temporaryPath, { force: true });
          attemptDetail = '';
          continue;
        }
        const result = feedback.finish();
        diagnostic.actualDecode = result.actualDecode;
        diagnostic.actualScale = result.actualScale;
        remaining();
        await request.validateSource?.();
        remaining();
        if (result.kind === 'disk' || result.kind === 'source' || result.kind === 'permissions' || result.kind === 'output') {
          attemptDetail = result.detail;
          throw encodingFailure(result.kind, result.publicDetail, undefined);
        }
        return diagnostic;
      }
    } catch (error) {
      await fs.rm(request.temporaryPath, { force: true }).catch(() => {});
      let terminalError = error;
      if (stopping() || (error instanceof Error && error.name === 'AbortError')) terminalError = cancelled(error);
      else if (deadline <= now()) terminalError = timedOut(options.timeoutMs, error);
      if (terminalError instanceof Error && ['AbortError', 'TimeoutError'].includes(terminalError.name)) pendingCapability = undefined;
      const message = errorText(terminalError);
      diagnostic.failure = attemptDetail && attemptDetail !== message ? `${message} (${attemptDetail})` : message;
      throw terminalError;
    } finally {
      if (binaryPath && pendingCapability && !stopping() && now() < deadline) {
        const latest = capabilityByPath.get(binaryPath);
        if (!latest || latest.observation < pendingCapability.observation) capabilityByPath.set(binaryPath, pendingCapability);
      }
      log(diagnostic);
    }
  };
}

export const runPreviewProxyTranscode = createPreviewProxyTranscodeRunner();
