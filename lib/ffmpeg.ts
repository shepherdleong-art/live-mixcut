import { processLifecycle } from './process-lifecycle.ts';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import ffmpegStatic from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';

const require = createRequire(import.meta.url);
function bundledFfprobePath(): string | undefined {
  // The old Windows 4.0.2 build can hang before completing H.264 metadata.
  // Keep the existing non-Windows selection until its platform acceptance.
  if (process.platform !== 'win32') return (ffprobeStatic as { path?: string })?.path;
  try {
    return (require('@ffprobe-installer/ffprobe') as { path: string }).path;
  } catch {
    // Optional platform packages may be unavailable; retain PATH/ffmpeg fallback.
    return undefined;
  }
}

const BINARY_VERSION_TIMEOUT_MS = 5_000;
/** 二进制可用性结论的复用窗口。每条素材一次 `-version` 同步探测约 78–104ms，24 条约 4.3 秒。 */
const BINARY_CACHE_MS = 300_000;

function canRunBinary(binPath: string): boolean {
  try {
    const r = spawnSync(binPath, ['-version'], { timeout: BINARY_VERSION_TIMEOUT_MS, windowsHide: true });
    return r.status === 0;
  } catch {
    return false;
  }
}

function ffmpegPaths() {
  const env = process.env.CREATIVE_STUDIO_FFMPEG;
  const configured = env && fs.existsSync(env) ? env : undefined;
  const bundled = typeof ffmpegStatic === 'string' && fs.existsSync(ffmpegStatic) ? ffmpegStatic : undefined;
  return { configured, bundled };
}

interface BinaryResolution { key: string; path: string; expiresAt: number }

const binaryCache = new Map<'ffmpeg' | 'ffprobe', BinaryResolution>();

function cachedResolution(kind: 'ffmpeg' | 'ffprobe', key: string): string | undefined {
  const cached = binaryCache.get(kind);
  return cached && cached.key === key && cached.expiresAt > Date.now() ? cached.path : undefined;
}

function rememberResolution(kind: 'ffmpeg' | 'ffprobe', key: string, path: string): string {
  binaryCache.set(kind, { key, path, expiresAt: Date.now() + BINARY_CACHE_MS });
  return path;
}

/** 测试/排障：丢掉缓存的二进制结论，下一次调用重新探测。 */
export function resetBinaryPathCache(): void {
  binaryCache.clear();
}

export function resolveFfmpegPath(): string {
  const { configured, bundled } = ffmpegPaths();
  const key = `ffmpeg|${configured ?? ''}|${bundled ?? ''}`;
  const cached = cachedResolution('ffmpeg', key);
  if (cached) return cached;
  for (const binary of [configured, bundled, 'ffmpeg']) {
    if (binary && canRunBinary(binary)) return rememberResolution('ffmpeg', key, binary);
  }
  // Last resort: return the static path even if it can't run — better to fail
  // with a clear spawn error than "ffmpeg not found".
  return rememberResolution('ffmpeg', key, bundled ?? 'ffmpeg');
}

/** Check each candidate as an owned child under the caller's current budget. */
export async function resolveFfmpegPathAsync(options: { signal?: AbortSignal; remainingMs: () => number }): Promise<string> {
  const { configured, bundled } = ffmpegPaths();
  for (const binaryPath of [configured, bundled, 'ffmpeg']) {
    if (!binaryPath) continue;
    const budgetMs = options.remainingMs();
    try {
      await runFfmpeg(['-version'], {
        binaryPath, signal: options.signal, timeoutMs: Math.min(budgetMs, BINARY_VERSION_TIMEOUT_MS),
      });
      return binaryPath;
    } catch (error) {
      if (error instanceof Error && (error.name === 'AbortError'
        || (error.name === 'TimeoutError' && budgetMs <= BINARY_VERSION_TIMEOUT_MS))) throw error;
    }
  }
  options.remainingMs();
  return bundled ?? 'ffmpeg';
}

export function resolveFfprobePath(): string {
  const env = process.env.CREATIVE_STUDIO_FFPROBE;
  const resolvedBundled = bundledFfprobePath();
  const cacheKey = `ffprobe|${env ?? ''}|${resolvedBundled ?? ''}`;
  const cachedPath = cachedResolution('ffprobe', cacheKey);
  if (cachedPath) return cachedPath;
  if (env && fs.existsSync(env) && canRunBinary(env)) return rememberResolution('ffprobe', cacheKey, env);
  if (resolvedBundled && fs.existsSync(resolvedBundled) && canRunBinary(resolvedBundled)) {
    return rememberResolution('ffprobe', cacheKey, resolvedBundled);
  }
  if (canRunBinary('ffprobe')) return rememberResolution('ffprobe', cacheKey, 'ffprobe');
  // Return the static path even if it can't run — probeDurationSec has a
  // ffmpeg-based fallback for this case.
  if (resolvedBundled && fs.existsSync(resolvedBundled)) return rememberResolution('ffprobe', cacheKey, resolvedBundled);
  return rememberResolution('ffprobe', cacheKey, 'ffprobe');
}

// Metadata probing is used directly by HTTP handlers. Candidate selection on
// that path must not run a synchronous `-version` child process per asset;
// the real async spawn below decides whether the candidate works and falls
// back to ffmpeg when it does not.
function resolveFfprobeCandidatePath(): string {
  const env = process.env.CREATIVE_STUDIO_FFPROBE;
  if (env && fs.existsSync(env)) return env;
  const bundled = bundledFfprobePath();
  if (bundled && fs.existsSync(bundled)) return bundled;
  return 'ffprobe';
}

function resolveFfmpegCandidatePath(): string {
  const { configured, bundled } = ffmpegPaths();
  return configured ?? bundled ?? 'ffmpeg';
}

export interface RunFfmpegOptions {
  /** 使用已解析的二进制，保证探测与编码运行的是同一个 FFmpeg。 */
  binaryPath?: string;
  /** 每次解析到 -progress 输出时回调（已换算为秒） */
  onProgressSec?: (outTimeSec: number) => void;
  /** 逐块收到 stderr 文本；用于读取 showinfo 等诊断输出，不改变错误处理。 */
  onStderrChunk?: (text: string) => void;
  timeoutMs?: number;
  /** 中止直接 FFmpeg 子进程；等子进程真正退出后才 reject 一个可区分的 AbortError */
  signal?: AbortSignal;
}

function makeAbortError(message: string): Error {
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

interface ActiveFfmpegProcess {
  abort(): void;
}

const activeFfmpegProcesses = processLifecycle.ffmpegProcesses;

/** Own every direct media child until its actual close, including probes/fallbacks. */
export function spawnMediaProcess(binary: string, args: string[], parentSignal?: AbortSignal) {
  if (processLifecycle.shuttingDown || parentSignal?.aborted) throw makeAbortError('media process aborted before start');
  const shutdown = new AbortController();
  const signal = parentSignal ? AbortSignal.any([parentSignal, shutdown.signal]) : shutdown.signal;
  const child = spawn(binary, args, { windowsHide: true });
  const onAbort = () => { child.kill('SIGKILL'); };
  const active: ActiveFfmpegProcess = { abort: () => { shutdown.abort(); } };
  activeFfmpegProcesses.add(active);
  signal.addEventListener('abort', onAbort, { once: true });
  // An error (including AbortError) can precede close while the PID is alive.
  child.once('close', () => {
    signal.removeEventListener('abort', onAbort);
    activeFfmpegProcesses.delete(active);
  });
  return { child, signal };
}

function captureMediaOutput(binary: string, args: string[], options: { signal?: AbortSignal; timeoutMs: number; onStderrChunk?: (text: string) => void }) {
  return new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve, reject) => {
    const { child, signal } = spawnMediaProcess(binary, args, options.signal);
    let stdout = '', stderr = '', error: Error | undefined, timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, options.timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      options.onStderrChunk?.(text);
      stderr = (stderr + text).slice(-8000);
    });
    child.once('error', cause => { error = cause; });
    child.once('close', code => {
      clearTimeout(timer);
      if (signal.aborted) reject(makeAbortError('media probe aborted'));
      else if (timedOut) reject(new Error(`media probe timeout after ${options.timeoutMs}ms`));
      else if (error) reject(error);
      else resolve({ stdout, stderr, code });
    });
  });
}

/** Broadcast shutdown to all owned FFmpeg/FFprobe children. */
export function abortRunningFfmpegProcesses(): number {
  const running = [...activeFfmpegProcesses];
  for (const entry of running) entry.abort();
  return running.length;
}

/**
 * 等待已广播中止的 FFmpeg 真正退出。
 * 返回超时后仍存活的直接 FFmpeg 数量，调用方可据此报告未收尾工作。
 */
export async function waitForFfmpegIdle(timeoutMs: number): Promise<number> {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (activeFfmpegProcesses.size > 0 && Date.now() < deadline) {
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  return activeFfmpegProcesses.size;
}

/** 运行 ffmpeg，非零退出码时用 stderr 尾部报错。args 必须含 -y 与输出路径。 */
export function runFfmpeg(args: string[], opts: RunFfmpegOptions = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted || processLifecycle.shuttingDown) {
      reject(makeAbortError('ffmpeg aborted before start'));
      return;
    }
    const { child, signal } = spawnMediaProcess(opts.binaryPath ?? resolveFfmpegPath(), args, opts.signal);
    let stderrTail = '';
    let settled = false;
    let aborted = false;
    let timedOut = false;
    let processError: Error | undefined;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    };
    const done = (err?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) reject(err);
      else resolve();
    };
    // 只标记 aborted 并终止子进程，不在这里直接 settle——真正的 reject 要等
    // 'close' 事件确认子进程已经退出，避免"以为终止了但进程其实还在跑"。
    const onAbort = () => {
      aborted = true;
      child.kill('SIGKILL');
    };
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();

    timer = opts.timeoutMs
      ? setTimeout(() => {
          if (settled || aborted) return;
          timedOut = true;
          child.kill('SIGKILL');
        }, opts.timeoutMs)
      : null;

    child.stdout.on('data', (buf: Buffer) => {
      if (!opts.onProgressSec) return;
      let last = -1;
      const re = /out_time_us=(\d+)/g;
      const text = buf.toString();
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) last = Number(m[1]);
      if (last >= 0) opts.onProgressSec(last / 1e6);
    });
    child.stderr.on('data', (buf: Buffer) => {
      const text = buf.toString();
      stderrTail = (stderrTail + text).slice(-4000);
      opts.onStderrChunk?.(text);
    });
    child.on('error', (err) => { processError = err; });
    child.on('close', (code) => {
      if (aborted) { done(makeAbortError('ffmpeg aborted')); return; }
      if (timedOut) {
        const error = new Error(`ffmpeg timeout after ${opts.timeoutMs}ms: ${stderrTail.slice(-500)}`);
        error.name = 'TimeoutError';
        done(error);
        return;
      }
      if (processError) done(processError);
      else if (code === 0) done();
      else done(new Error(`ffmpeg exited with code ${code}: ${stderrTail.slice(-1500)}`));
    });
  });
}

// 与 PROBE_VIDEO_MEDIA_TIMEOUT_MS 同因：ffprobe 偶发在 spawn 后永久卡死
// （Windows 上观测到子进程 0 CPU、永不退出），没有超时会拖死整个调用方。
const PROBE_DURATION_FFPROBE_TIMEOUT_MS = 10_000;
// ffmpeg 兜底要完整解码（-f null -），长文件耗时长一些，给更宽的窗口。
const PROBE_DURATION_FFMPEG_TIMEOUT_MS = 60_000;

/** Probe duration with cancellable, process-owned children; shutdown never starts a fallback. */
export async function probeDurationSec(filePath: string, options: { signal?: AbortSignal } = {}): Promise<number> {
  try {
    const result = await captureMediaOutput(resolveFfprobeCandidatePath(),
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', filePath],
      { signal: options.signal, timeoutMs: PROBE_DURATION_FFPROBE_TIMEOUT_MS });
    const duration = parseFloat(result.stdout.trim());
    if (result.code === 0 && Number.isFinite(duration)) return duration;
  } catch (error) {
    if (processLifecycle.shuttingDown || options.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
  }
  let duration: number | undefined;
  let metadataTail = '';
  const result = await captureMediaOutput(resolveFfmpegCandidatePath(), ['-i', filePath, '-f', 'null', '-'], {
    signal: options.signal, timeoutMs: PROBE_DURATION_FFMPEG_TIMEOUT_MS,
    onStderrChunk(text) {
      if (duration !== undefined) return;
      const metadata = metadataTail + text;
      // Keep parsed metadata separately: later decode progress can evict the
      // initial header from the bounded error tail. The terminator also avoids
      // accepting a seconds value split across stream chunks.
      const match = metadata.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)(?=[,\s])/);
      if (match) {
        const value = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
        if (Number.isFinite(value)) duration = value;
      }
      metadataTail = metadata.slice(-64);
    },
  });
  if (duration !== undefined) return duration;
  throw new Error(`ffprobe failed for ${filePath} (ffmpeg fallback also failed): ${result.stderr.slice(-500)}`);
}

/**
 * 视频流自身的时长和起点。相机原片的音轨可能比画面长，容器时长会把“素材结尾”
 * 撑到没有画面的位置；抽帧、正片边界和端点覆盖都以最后可解码画面为准。
 * start_time 非 0 的容器（MPEG-TS 等）用它把 showinfo 的绝对时间换算回 0 起点。
 * ffprobe 读不到时退回容器时长、起点 0，端点探测仍会按实际画面判断覆盖。
 */
export async function probeVideoStreamTiming(filePath: string, options: { signal?: AbortSignal } = {}):
Promise<{ durationUs: number; startUs: number }> {
  try {
    const result = await captureMediaOutput(resolveFfprobeCandidatePath(),
      ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=duration,start_time', '-of', 'json', filePath],
      { signal: options.signal, timeoutMs: PROBE_DURATION_FFPROBE_TIMEOUT_MS });
    const parsed = JSON.parse(result.stdout) as { streams?: Array<{ duration?: string; start_time?: string }> };
    const duration = parseFloat(parsed.streams?.[0]?.duration ?? '');
    const start = parseFloat(parsed.streams?.[0]?.start_time ?? '');
    if (result.code === 0 && Number.isFinite(duration) && duration > 0) {
      return { durationUs: Math.round(duration * 1_000_000), startUs: Number.isFinite(start) ? Math.round(start * 1_000_000) : 0 };
    }
  } catch (error) {
    if (processLifecycle.shuttingDown || options.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
  }
  return { durationUs: Math.round((await probeDurationSec(filePath, options)) * 1_000_000), startUs: 0 };
}

/** 视频流时长；需要同时换算绝对时间时用 probeVideoStreamTiming。 */
export async function probeVideoStreamDurationSec(filePath: string, options: { signal?: AbortSignal } = {}): Promise<number> {
  return (await probeVideoStreamTiming(filePath, options)).durationUs / 1_000_000;
}

export interface VideoMediaProbe {
  /** 容器时长（文件总长）；兼容旧字段，不能当画面长度用。 */
  durationUs: number;
  /**
   * 视频流自身的时长；画面取段、排时间和成片越界都按它判。
   * ffprobe 读不到（部分容器不写流时长）时回退容器时长，并用
   * `videoDurationSource = 'container'` 标记来源。
   */
  videoDurationUs?: number;
  /** 视频流起点（容器时间基）；0 表示从容器零点开始。 */
  videoStartUs?: number;
  /** 视频流时长的来源：`stream` 为 ffprobe 流时长，`container` 为回退值。 */
  videoDurationSource?: 'stream' | 'container';
  /**
   * 第一条音轨的时长；原声区间按它判越界。相机原片的音轨常比画面长，
   * 所以它和 `videoDurationUs` 必须分开核验。没有音轨时缺失。
   */
  audioDurationUs?: number;
  audioStartUs?: number;
  /** 音轨时长的来源：`stream` 为 ffprobe 流时长，`container` 为回退值。 */
  audioDurationSource?: 'stream' | 'container';
  /** 显示宽（已按旋转元数据归一：±90/270° 时与 height 交换） */
  width: number;
  /** 显示高（同上） */
  height: number;
  /** 视频流旋转前的画面尺寸，不含解码缓冲的对齐填充。 */
  codedWidth?: number;
  codedHeight?: number;
  /** 能独立还原显示方向的直角旋转。镜像或无法确认完整变换时缺失。 */
  rotation?: 0 | 90 | 180 | 270;
  fps: number;
  /** Whether metadata contains at least one audio stream. */
  hasAudio?: boolean;
  videoCodec?: string;
  pixelFormat?: string;
  colorSpace?: string;
  averageFps?: number;
  audioCodec?: string;
  audioSampleRate?: number;
  /** 第一条音轨的声道数；源文件无音轨时为空。 */
  audioChannels?: number;
  format?: string;
  errorMessage?: string;
}

// Metadata-only read, not a transcode — much shorter than runFfmpeg's 30s
// (used elsewhere for actual frame extraction). probeVideoMedia is now
// awaited directly inside live HTTP handlers (final-edit context route +
// module-4 thumbnail route), so a hung ffprobe (e.g. reading a truncated
// file from an interrupted download) must not be able to block a request
// indefinitely.
const PROBE_VIDEO_MEDIA_TIMEOUT_MS = 10_000;

/**
 * ffprobe 一次性取时长 + 视频流宽高/帧率（JSON 输出）。只做元数据读取（毫秒级），
 * 不转码，供成片模块 4 视频列表/缩略图使用。ffprobe 不可用或读取失败时，异步
 * 回退到 ffmpeg 的输入元数据输出（不解码完整视频）；两者都失败才返回全零结果。
 * 失败仍不 reject，避免一条损坏视频打断整份 context 响应；errorMessage 保留 stderr
 * 尾部，供导入接口返回可观察的诊断。
 */
export function probeVideoMedia(filePath: string, options: { signal?: AbortSignal } = {}): Promise<VideoMediaProbe> {
  let signal = options.signal;
  const aborted = (): VideoMediaProbe => ({ durationUs: 0, width: 0, height: 0, fps: 0, errorMessage: 'media probe aborted' });
  if (signal?.aborted || processLifecycle.shuttingDown) return Promise.resolve(aborted());
  return new Promise((resolve) => {
    try {
      const owned = spawnMediaProcess(resolveFfprobeCandidatePath(),
        ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,pix_fmt,color_space,avg_frame_rate,sample_rate,channels,width,height,r_frame_rate,duration,start_time:stream_tags=rotate:stream_side_data=side_data_type,rotation,displaymatrix:format=duration,format_name', '-of', 'json', filePath], signal);
      const child = owned.child;
      signal = owned.signal;
      let out = '';
      let stderrTail = '';
      let settled = false;
      let fallbackStarted = false;
      const onAbort = () => { child.kill('SIGKILL'); };
      const finish = (result: VideoMediaProbe) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(result);
      };
      const fallbackToFfmpeg = () => {
        if (settled || fallbackStarted) return;
        fallbackStarted = true;
        clearTimeout(timer);
        if (signal?.aborted) { finish(aborted()); return; }
        probeVideoMediaWithFfmpeg(filePath, stderrTail, signal).then(finish);
      };
      // Mirrors runFfmpeg's timeout guard above (kill + settle rather than
      // hang forever), but — per this function's documented "never reject"
      // contract — a timeout resolves the same all-zero fallback as any
      // other probe failure instead of rejecting.
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        stderrTail = `${stderrTail}\nffprobe timeout after ${PROBE_VIDEO_MEDIA_TIMEOUT_MS}ms`.slice(-4000);
        fallbackToFfmpeg();
      }, PROBE_VIDEO_MEDIA_TIMEOUT_MS);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
      child.stdout.on('data', (b: Buffer) => { out += b.toString(); });
      child.stderr.on('data', (b: Buffer) => { stderrTail = (stderrTail + b.toString()).slice(-4000); });
      child.on('error', (error) => {
        stderrTail = `${stderrTail}\n${error.message}`.slice(-4000);
        fallbackToFfmpeg();
      });
      child.on('close', (code) => {
        if (settled || fallbackStarted) return;
        if (signal?.aborted) { finish(aborted()); return; }
        if (code !== 0) { fallbackToFfmpeg(); return; }
        try {
          const parsed = JSON.parse(out) as { streams?: Array<{ codec_type?: string; codec_name?: string; pix_fmt?: string; color_space?: string; avg_frame_rate?: string; sample_rate?: string; channels?: number; width?: number; height?: number; r_frame_rate?: string; duration?: string; start_time?: string; tags?: { rotate?: string }; side_data_list?: Array<{ side_data_type?: string; rotation?: number | string; displaymatrix?: string }> }>; format?: { duration?: string; format_name?: string } };
          const stream = parsed.streams?.find(({ codec_type }) => codec_type === 'video')
            ?? parsed.streams?.find(({ width, height }) => Number(width) > 0 && Number(height) > 0);
          const audioStream = parsed.streams?.find(({ codec_type }) => codec_type === 'audio');
          const durationSec = parseFloat(parsed.format?.duration ?? '');
          if (!stream || !Number.isFinite(durationSec) || !Number(stream.width) || !Number(stream.height)) { fallbackToFfmpeg(); return; }
          // §7.3 要求读取旋转信息：displaymatrix side data（如 -90）优先，legacy rotate tag 兜底。
          // 下游（分析/预览/缩略图）统一消费显示尺寸，±90/270° 时交换宽高。
          const matrix = stream.side_data_list?.find(item => item.side_data_type === 'Display Matrix' || item.rotation !== undefined);
          const rotation = matrix?.rotation ?? stream.tags?.rotate ?? (matrix ? null : 0);
          // 流时长可能缺失（部分 MPEG-TS）；缺失时回退容器时长并标记来源，下游据此知道
          // 画面长度只是保守值，不能假装已经读到视频流。
          const videoDurationSec = parseFloat(stream.duration ?? '');
          const videoStartSec = parseFloat(stream.start_time ?? '');
          const audioDurationSec = parseFloat(audioStream?.duration ?? '');
          finish({
            durationUs: Math.round(durationSec * 1_000_000),
            videoDurationUs: Number.isFinite(videoDurationSec) && videoDurationSec > 0
              ? Math.round(videoDurationSec * 1_000_000) : Math.round(durationSec * 1_000_000),
            videoStartUs: Number.isFinite(videoStartSec) ? Math.round(videoStartSec * 1_000_000) : 0,
            videoDurationSource: Number.isFinite(videoDurationSec) && videoDurationSec > 0 ? 'stream' : 'container',
            ...(audioStream ? {
              audioStartUs: Math.round(parseFloat(audioStream.start_time ?? '0') * 1_000_000) || 0,
              audioDurationUs: Number.isFinite(audioDurationSec) && audioDurationSec > 0
                ? Math.round(audioDurationSec * 1_000_000) : Math.round(durationSec * 1_000_000),
              audioDurationSource: Number.isFinite(audioDurationSec) && audioDurationSec > 0 ? 'stream' as const : 'container' as const,
            } : {}),
            ...videoDimensions(Number(stream.width), Number(stream.height), rotation, !matrix || isQuarterTurnDisplayMatrix(matrix.displaymatrix)),
            fps: parseFrameRateFraction(stream.r_frame_rate),
            hasAudio: Boolean(audioStream),
            audioChannels: audioStream && Number.isSafeInteger(audioStream.channels) ? Number(audioStream.channels) : undefined,
            videoCodec: stream.codec_name || '',
            colorSpace: stream.color_space,
            averageFps: parseFrameRateFraction(stream.avg_frame_rate),
            pixelFormat: stream.pix_fmt || '',
            audioCodec: audioStream?.codec_name || '',
            audioSampleRate: Number(audioStream?.sample_rate) || 0,
            format: parsed.format?.format_name || '',
          });
        } catch {
          fallbackToFfmpeg();
        }
      });
    } catch (error) {
      probeVideoMediaWithFfmpeg(filePath, error instanceof Error ? error.message : String(error), signal).then(resolve);
    }
  });
}

function probeVideoMediaWithFfmpeg(filePath: string, ffprobeError: string, signal?: AbortSignal): Promise<VideoMediaProbe> {
  if (signal?.aborted || processLifecycle.shuttingDown) return Promise.resolve({ durationUs: 0, width: 0, height: 0, fps: 0, errorMessage: 'media probe aborted' });
  return new Promise<VideoMediaProbe>((resolve) => {
    let stderrTail = '';
    let settled = false;
    const owned = spawnMediaProcess(resolveFfmpegCandidatePath(), ['-hide_banner', '-i', filePath], signal);
    const child = owned.child;
    signal = owned.signal;
    const onAbort = () => { child.kill('SIGKILL'); };
    const finish = (result: VideoMediaProbe) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };
    const failed = (message?: string) => finish({
      durationUs: 0,
      width: 0,
      height: 0,
      fps: 0,
      errorMessage: [ffprobeError, stderrTail, message].filter(Boolean).join('\n').slice(-1500),
    });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      failed(`ffmpeg metadata probe timeout after ${PROBE_VIDEO_MEDIA_TIMEOUT_MS}ms`);
    }, PROBE_VIDEO_MEDIA_TIMEOUT_MS);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
    child.stdout.on('data', () => {});
    child.stderr.on('data', (buffer: Buffer) => { stderrTail = (stderrTail + buffer.toString()).slice(-8000); });
    child.on('error', (error) => failed(error.message));
    child.on('close', () => {
      if (settled) return;
      if (signal?.aborted) { failed('media probe aborted'); return; }
      const durationMatch = stderrTail.match(/Duration:\s*(\d+):(\d+):([\d.]+)/);
      const formatMatch = stderrTail.match(/Input #0,\s*(.+?),\s+from /);
      const lines = stderrTail.split(/\r?\n/);
      const videoIndex = lines.findIndex(line => /Stream .*Video:/.test(line));
      const videoLine = lines[videoIndex] || '';
      const audioLine = lines.find(line => /Stream .*Audio:/.test(line)) || '';
      const channelToken = audioLine.match(/,\s*(mono|stereo|[\d.]+(?:\.\d+)?(?:s| channels?))\b/i)?.[1]?.toLowerCase();
      const audioChannels = channelToken === 'mono' ? 1 : channelToken?.startsWith('stereo') ? 2
        : channelToken ? Number.parseInt(channelToken, 10) || undefined : undefined;
      const dimensionsMatch = videoLine.match(/Video:[^\n]*?(?:,|\s)(\d{2,6})x(\d{2,6})(?=[,\s\[]|$)/);
      if (!durationMatch || !dimensionsMatch) { failed('ffmpeg metadata output did not contain a readable video stream'); return; }
      const durationSec = Number(durationMatch[1]) * 3600 + Number(durationMatch[2]) * 60 + Number(durationMatch[3]);
      const fpsMatch = videoLine.match(/(?:,|\s)(\d+(?:\.\d+)?)\s*fps(?:,|\s)/);
      if (!Number.isFinite(durationSec) || durationSec <= 0) { failed('ffmpeg returned an invalid video duration'); return; }
      // ffmpeg -i 的旋转线索：`rotate : 90`（流元数据）或 `displaymatrix: rotation of -90.00 degrees`。
      const nextStream = lines.findIndex((line, index) => index > videoIndex && /^\s*Stream #/.test(line));
      const videoDetails = lines.slice(videoIndex + 1, nextStream < 0 ? undefined : nextStream).join('\n');
      const rotation = videoDetails.match(/rotation of\s+(-?[\d.]+)\s+degrees/)?.[1]
        ?? videoDetails.match(/rotate\s*:\s*(-?[\d.]+)/)?.[1]
        ?? (/displaymatrix|\brotate\s*:/i.test(videoDetails) ? null : 0);
      const durationUs = Math.round(durationSec * 1_000_000);
      finish({
        durationUs,
        // `ffmpeg -i` 的元数据只给容器时长；这里明确标记回退来源，
        // 不把文件总长当成画面长度。
        videoDurationUs: durationUs,
        videoStartUs: 0,
        videoDurationSource: 'container',
        ...(audioLine ? { audioDurationUs: durationUs, audioDurationSource: 'container' as const } : {}),
        // 此路径只看得到矩阵的角度，保留显示尺寸，让 FFmpeg 自行处理可能的镜像。
        ...videoDimensions(Number(dimensionsMatch[1]), Number(dimensionsMatch[2]), rotation, !/displaymatrix|rotation of/i.test(videoDetails)),
        fps: fpsMatch ? Number(fpsMatch[1]) || 0 : 0,
        hasAudio: Boolean(audioLine),
        audioChannels,
        videoCodec: videoLine.match(/Video:\s*([^,\s]+)/)?.[1] || '',
        pixelFormat: videoLine.match(/Video:[^\n]*?,\s*([A-Za-z0-9_]+)(?:\([^)]*\))?,\s*\d{2,6}x\d{2,6}/)?.[1] || '',
        audioCodec: audioLine.match(/Audio:\s*([^,\s]+)/)?.[1] || '',
        audioSampleRate: Number(audioLine.match(/,\s*(\d+)\s*Hz/)?.[1]) || 0,
        format: formatMatch?.[1]?.trim() || '',
      });
    });
  }).catch((error: unknown) => ({
    // spawn can throw synchronously (e.g. a truncated Windows executable).
    // Always settle the caller's metadata request, including the fallback.
    durationUs: 0,
    width: 0,
    height: 0,
    fps: 0,
    errorMessage: [ffprobeError, error instanceof Error ? error.message : String(error)].filter(Boolean).join('\n').slice(-1500),
  }));
}

function parseFrameRateFraction(value: string | undefined): number {
  if (!value) return 0;
  const [numerator, denominator] = value.split('/').map(Number);
  if (!Number.isFinite(numerator)) return 0;
  if (!denominator || !Number.isFinite(denominator)) return numerator;
  return numerator / denominator;
}

/** FFprobe 的定点矩阵里，只有单位旋转块可用单个角度重建；镜像也能报同一角度。 */
export function isQuarterTurnDisplayMatrix(matrix?: string): boolean {
  if (!matrix) return false;
  const values = matrix.trim().replace(/^[ \t]*[\da-f]+:[ \t]*/gmi, '').split(/\s+/).map(Number);
  const [a, b, u, c, d, v, , , w] = values;
  const unit = 1 << 16;
  return values.length === 9 && u === 0 && v === 0 && w === (1 << 30)
    && a === d && b === -c
    && ((Math.abs(a) === unit && b === 0) || (a === 0 && Math.abs(b) === unit));
}

function videoDimensions(codedWidth: number, codedHeight: number, rotationValue: number | string | null, rotationOnly: boolean) {
  const degrees = rotationValue === null || rotationValue === '' ? NaN : Number(rotationValue);
  const normalized = ((Math.round(degrees) % 360) + 360) % 360;
  const swap = normalized === 90 || normalized === 270;
  const rotation = rotationOnly && Number.isInteger(degrees)
    && (normalized === 0 || normalized === 90 || normalized === 180 || normalized === 270) ? normalized : undefined;
  return {
    width: swap ? codedHeight : codedWidth,
    height: swap ? codedWidth : codedHeight,
    codedWidth,
    codedHeight,
    rotation,
  } as const;
}

const filterCache = new Map<string, boolean>();

/** 探测滤镜可用性（sidechaincompress / tpad 等），结果缓存 */
export async function supportsFilter(name: string): Promise<boolean> {
  if (processLifecycle.shuttingDown) return false;
  const cached = filterCache.get(name);
  if (cached !== undefined) return cached;
  try {
    const result = await captureMediaOutput(resolveFfmpegCandidatePath(), ['-hide_banner', '-filters'], { timeoutMs: 10_000 });
    const available = result.code === 0 && new RegExp(`\\s${name}\\s`).test(result.stdout);
    filterCache.set(name, available);
    return available;
  } catch { return false; }
}
