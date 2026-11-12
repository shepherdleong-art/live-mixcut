import { resolveFfmpegPath, spawnMediaProcess } from '../ffmpeg.ts';
import { AUDIO_TARGET_LUFS, AUTO_GAIN_LIMIT_DB } from './audio-contract.ts';

export const MIN_LOUDNESS_DURATION_US = 400_000;
export type AudioLoudnessStatus = 'measured' | 'too_short' | 'unmeasured';

export interface AudioLoudnessFact {
  measuredLufs: number | null;
  autoGainDb: number;
  autoGainLimited: boolean;
  status: AudioLoudnessStatus;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundDb(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function noAudioLoudness(status: Extract<AudioLoudnessStatus, 'too_short' | 'unmeasured'>): AudioLoudnessFact {
  return { measuredLufs: null, autoGainDb: 0, autoGainLimited: false, status };
}

/** 固定增益调平；超过 ±20 dB 时保留限制事实，不悄悄做动态归一。 */
export function audioLoudnessFact(measuredLufs: number | null): AudioLoudnessFact {
  if (measuredLufs === null || !Number.isFinite(measuredLufs)) return noAudioLoudness('unmeasured');
  const requested = AUDIO_TARGET_LUFS - measuredLufs;
  const autoGainDb = roundDb(clamp(requested, -AUTO_GAIN_LIMIT_DB, AUTO_GAIN_LIMIT_DB));
  return {
    measuredLufs: roundDb(measuredLufs),
    autoGainDb,
    autoGainLimited: requested < -AUTO_GAIN_LIMIT_DB || requested > AUTO_GAIN_LIMIT_DB,
    status: 'measured',
  };
}

/** 从 FFmpeg ebur128 的 Summary 里读 Integrated loudness。 */
export function parseIntegratedLufs(stderr: string): number | null {
  const summary = stderr.slice(Math.max(0, stderr.lastIndexOf('Integrated loudness:')));
  const match = /I:\s*(-?(?:\d+(?:\.\d+)?|inf))\s*LUFS/i.exec(summary);
  if (!match) return null;
  if (/^-?inf$/i.test(match[1])) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

export interface MeasureFileOptions {
  filePath: string;
  sourceInUs: number;
  sourceOutUs: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** 与原片一致：单声道复制到左右声道；双声道原样保留。 */
  channels?: number;
}

/** 只测量文件中的实际取用区间。 */
export async function measureIntegratedLoudness(options: MeasureFileOptions): Promise<number | null> {
  const durationUs = options.sourceOutUs - options.sourceInUs;
  if (!Number.isSafeInteger(options.sourceInUs) || options.sourceInUs < 0
    || !Number.isSafeInteger(options.sourceOutUs) || durationUs <= 0) return null;
  if (durationUs < MIN_LOUDNESS_DURATION_US) return null;
  const from = (options.sourceInUs / 1_000_000).toFixed(6);
  const to = (options.sourceOutUs / 1_000_000).toFixed(6);
  const stereoLayout = options.channels === 1 ? 'pan=stereo|c0=c0|c1=c0' : 'aformat=channel_layouts=stereo';
  const args = [
    '-hide_banner', '-nostats', '-i', options.filePath,
    // Renderer 会把单声道原声/配音复制到左右声道，最终 EBU R128 按双声道求和。
    // 测量阶段使用同一声道映射，固定增益才能落到成片整体响度上。
    '-filter_complex', `atrim=start=${from}:end=${to},asetpts=PTS-STARTPTS,${stereoLayout},ebur128=peak=true`,
    '-f', 'null', '-',
  ];
  return new Promise<number | null>((resolve, reject) => {
    const { child, signal } = spawnMediaProcess(resolveFfmpegPath(), args, options.signal);
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => child.kill('SIGKILL'), options.timeoutMs ?? 60_000);
    const finish = (error?: Error, value: number | null = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error); else resolve(value);
    };
    child.stderr.on('data', chunk => {
      stderr = (stderr + chunk.toString()).slice(-64_000);
    });
    child.once('error', error => finish(error));
    child.once('close', code => {
      if (signal.aborted) finish(Object.assign(new Error('loudness measurement aborted'), { name: 'AbortError' }));
      else if (code === 0) finish(undefined, parseIntegratedLufs(stderr));
      else finish(new Error(`loudness measurement failed with code ${code}: ${stderr.slice(-800)}`));
    });
  });
}
