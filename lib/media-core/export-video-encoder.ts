import { resolveFfmpegPath, runFfmpeg, type RunFfmpegOptions } from '../ffmpeg.ts';
import { FINAL_EDIT_FPS } from './render-contract.ts';
import { withMediaLane } from './media-work-pool.ts';

export type ExportEncoder = 'h264_nvenc' | 'h264_qsv' | 'h264_amf' | 'h264_videotoolbox' | 'libx264';

interface EncoderCandidate {
  encoder: ExportEncoder;
  args: string[];
}

const CPU_ARGS = ['-c:v', 'libx264', '-preset', 'medium', '-crf', '20'];
const HARDWARE_CANDIDATES: Record<NodeJS.Platform, EncoderCandidate[]> = {
  win32: [
    { encoder: 'h264_nvenc', args: ['-c:v', 'h264_nvenc', '-preset', 'p5', '-tune', 'hq', '-rc', 'vbr', '-cq', '20', '-b:v', '0'] },
    { encoder: 'h264_qsv', args: ['-c:v', 'h264_qsv', '-preset', 'medium', '-global_quality', '20'] },
    { encoder: 'h264_amf', args: ['-c:v', 'h264_amf', '-quality', 'quality', '-rc', 'cqp', '-qp_i', '20', '-qp_p', '20', '-qp_b', '20'] },
  ],
  darwin: [
    { encoder: 'h264_videotoolbox', args: ['-c:v', 'h264_videotoolbox', '-allow_sw', '0', '-q:v', '65'] },
  ],
  aix: [],
  android: [],
  freebsd: [],
  haiku: [],
  linux: [],
  openbsd: [],
  sunos: [],
  cygwin: [],
  netbsd: [],
};

function encoderArgs(encoder: ExportEncoder): string[] {
  if (encoder === 'libx264') return CPU_ARGS;
  for (const candidates of Object.values(HARDWARE_CANDIDATES)) {
    const found = candidates.find(candidate => candidate.encoder === encoder);
    if (found) return found.args;
  }
  return CPU_ARGS;
}

function assertActive(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const error = new Error('导出编码已中止');
  error.name = 'AbortError';
  throw error;
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

/** Shared by both final exporters; previews, proxies and the CPU filter graph stay unchanged. */
export function createExportVideoRunner(deps: {
  run?: typeof runFfmpeg;
  resolvePath?: typeof resolveFfmpegPath;
  now?: () => number;
  platform?: NodeJS.Platform;
} = {}) {
  const run = deps.run ?? runFfmpeg;
  const resolvePath = deps.resolvePath ?? resolveFfmpegPath;
  const now = deps.now ?? Date.now;
  const platform = deps.platform ?? process.platform;
  const candidates = HARDWARE_CANDIDATES[platform] ?? [];
  let cached: { path: string; supported: Map<ExportEncoder, boolean>; expiresAt: number } | undefined;
  const cooldown = new Map<ExportEncoder, number>();

  const probe = async (candidate: EncoderCandidate, options: RunFfmpegOptions,
    remainingTimeout: () => number | undefined, binaryPath: string): Promise<boolean> => {
    try {
      await run([
        '-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
        '-i', `color=black:s=256x256:r=${FINAL_EDIT_FPS}`, '-frames:v', '2', '-an',
        ...candidate.args, '-pix_fmt', 'yuv420p', '-f', 'null', '-',
      ], { signal: options.signal, timeoutMs: Math.min(10_000, remainingTimeout() ?? 10_000), binaryPath });
      return true;
    } catch (error) {
      // Process-level shutdown can raise AbortError without aborting this task's signal.
      if (isAbort(error)) throw error;
      assertActive(options.signal);
      remainingTimeout();
      return false;
    }
  };

  // args must describe ONE temporary output, with its path last and no video encoder options.
  // The caller verifies the finished file and atomically publishes it, as before.
  return async function runExportVideo(args: string[], options: RunFfmpegOptions = {}): Promise<ExportEncoder> {
    assertActive(options.signal);
    const startedAt = now();
    const remainingTimeout = () => {
      if (!options.timeoutMs) return undefined;
      const remaining = options.timeoutMs - (now() - startedAt);
      if (remaining <= 0) throw new Error(`导出编码超时（${options.timeoutMs}ms）`);
      return remaining;
    };
    let selected: EncoderCandidate = { encoder: 'libx264', args: CPU_ARGS };
    let binaryPath = '';
    if (process.env.CREATIVE_STUDIO_EXPORT_ENCODER !== 'cpu') {
      binaryPath = resolvePath();
      const nowMs = now();
      if (!cached || cached.path !== binaryPath || cached.expiresAt <= now()) {
        const supported = new Map<ExportEncoder, boolean>();
        for (const candidate of candidates) {
          supported.set(candidate.encoder, await probe(candidate, options, remainingTimeout, binaryPath));
        }
        assertActive(options.signal);
        cached = { path: binaryPath, supported, expiresAt: now() + 300_000 };
      }
      for (const candidate of candidates) {
        if (!cached.supported.get(candidate.encoder)) continue;
        if ((cooldown.get(candidate.encoder) ?? 0) > nowMs) continue;
        selected = candidate;
        break;
      }
    }
    const encode = async (selected: ExportEncoder) => {
      assertActive(options.signal);
      const timeoutMs = remainingTimeout();
      console.info(`[export-video] encoder=${selected}`);
      await withMediaLane('export', () => run([
        ...args.slice(0, -1), ...encoderArgs(selected),
        '-y', args[args.length - 1],
      ], { ...options, timeoutMs }), options.signal);
      assertActive(options.signal);
    };
    const ordered = [selected, ...candidates.filter(candidate => candidate.encoder !== selected.encoder),
      { encoder: 'libx264' as const, args: CPU_ARGS }];
    try {
      await encode(selected.encoder);
      return selected.encoder;
    } catch (error) {
      if (selected.encoder === 'libx264' || isAbort(error)) throw error;
      assertActive(options.signal);
      remainingTimeout();
      // A driver/session failure after probing must not block export or poison
      // future jobs forever. Cool down only this encoder, then try the next
      // hardware candidate before CPU.
      cooldown.set(selected.encoder, now() + 60_000);
      if (cached) cached.supported.set(selected.encoder, false);
      console.info(`[export-video] ${selected.encoder} 编码失败，尝试下一级编码器`);
      options.onProgressSec?.(0);
      let lastError = error;
      for (const candidate of ordered) {
        if (candidate.encoder === selected.encoder) continue;
        if (candidate.encoder !== 'libx264') {
          if (!cached?.supported.get(candidate.encoder)) continue;
          if ((cooldown.get(candidate.encoder) ?? 0) > now()) continue;
        }
        try {
          await encode(candidate.encoder);
          return candidate.encoder;
        } catch (nextError) {
          if (isAbort(nextError)) throw nextError;
          assertActive(options.signal);
          remainingTimeout();
          lastError = nextError;
          if (candidate.encoder !== 'libx264') {
            cooldown.set(candidate.encoder, now() + 60_000);
            if (cached) cached.supported.set(candidate.encoder, false);
            console.info(`[export-video] ${candidate.encoder} 编码失败，继续回退`);
            options.onProgressSec?.(0);
          }
        }
      }
      throw lastError;
    }
  };
}

export const runExportVideo = createExportVideoRunner();
