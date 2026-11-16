import fs from 'node:fs';
import {
  resolveFfprobePath, spawnMediaProcess,
} from '../../ffmpeg.ts';
import type { LunaPreparedFrame } from './sampling.ts';

const US = 1_000_000;
const FFPROBE_TIMEOUT_MS = 30_000;

export interface LunaVideoTiming {
  /** ffprobe stream start_time before normalization; retained for traceability. */
  containerStartUs: number | null;
  /** Actual first decoded picture PTS. This is the source anchor for media-relative time zero. */
  sourceStartUs: number;
  /** Actual last picture end in the source timeline. */
  sourceEndUs: number;
  /** Exclusive media-relative video-stream duration, never the longer audio/container duration. */
  durationUs: number;
  firstFrameSourcePtsUs: number;
  lastFrameSourcePtsUs: number;
  frameRate: number | null;
  variableFrameRate: boolean;
  frameCount: number;
  timeBase: string | null;
  width: number;
  height: number;
}

export interface LunaSourceIdentity {
  path: string;
  size: number;
  mtimeMs: number;
}

export interface LunaPreparedVideo {
  timing: LunaVideoTiming;
  frames: LunaPreparedFrame[];
  source: LunaSourceIdentity;
}

interface ProbeStream {
  start_time?: string;
  duration?: string;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  time_base?: string;
  width?: number;
  height?: number;
}

interface ProbeFrame {
  best_effort_timestamp_time?: string;
  pts_time?: string;
  pkt_duration_time?: string;
}

interface ProbeJson {
  streams?: ProbeStream[];
  format?: { duration?: string };
  frames?: ProbeFrame[];
}

function abortError(): Error {
  const error = new Error('Luna boundary media probe aborted');
  error.name = 'AbortError';
  return error;
}

function finiteNumber(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''));
  return Number.isFinite(parsed) ? parsed : null;
}

function fraction(value: string | undefined): number | null {
  if (!value) return null;
  const [numerator, denominator] = value.split('/').map(Number);
  if (!Number.isFinite(numerator)) return null;
  if (!denominator || !Number.isFinite(denominator)) return numerator || null;
  return numerator / denominator || null;
}

async function readProbeJson(filePath: string, signal?: AbortSignal): Promise<ProbeJson> {
  signal?.throwIfAborted();
  const args = [
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_streams',
    '-show_frames',
    '-show_entries',
    'stream=start_time,duration,avg_frame_rate,r_frame_rate,time_base,width,height:format=duration:frame=best_effort_timestamp_time,pts_time,pkt_duration_time',
    '-of', 'json',
    filePath,
  ];
  return new Promise<ProbeJson>((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const { child } = spawnMediaProcess(resolveFfprobePath(), args, signal);
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(JSON.parse(stdout) as ProbeJson);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(new Error(`Luna 视频流取证超时（${FFPROBE_TIMEOUT_MS}ms）`));
    }, FFPROBE_TIMEOUT_MS);
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-4000); });
    child.once('error', error => finish(error));
    child.once('close', code => {
      if (signal?.aborted) { finish(abortError()); return; }
      if (code !== 0) {
        finish(new Error(`Luna 视频流取证失败（ffprobe ${code}）：${stderr.slice(-1200)}`));
        return;
      }
      try {
        JSON.parse(stdout);
        finish();
      } catch {
        finish(new Error('Luna 视频流取证失败：ffprobe 未返回有效 JSON'));
      }
    });
  });
}

function median(values: readonly number[]): number {
  if (!values.length) return 0;
  const ordered = values.slice().sort((left, right) => left - right);
  return ordered[Math.floor(ordered.length / 2)];
}

function sourceIdentity(filePath: string): LunaSourceIdentity {
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) throw new Error(`Luna 边界输入不是文件：${filePath}`);
  return { path: filePath, size: stat.size, mtimeMs: stat.mtimeMs };
}

function sameIdentity(left: LunaSourceIdentity, right: LunaSourceIdentity): boolean {
  return left.size === right.size && left.mtimeMs === right.mtimeMs;
}

/**
 * Read actual video-stream timing and every decoded picture PTS.
 *
 * Range math is media-relative from the first decoded picture. The raw source
 * PTS and container start remain attached so non-zero-start files and VFR are
 * observable rather than inferred from frame indices.
 */
export async function prepareLunaVideo(input: {
  filePath: string;
  signal?: AbortSignal;
}): Promise<LunaPreparedVideo> {
  input.signal?.throwIfAborted();
  const before = sourceIdentity(input.filePath);
  const json = await readProbeJson(input.filePath, input.signal);
  input.signal?.throwIfAborted();
  if (!sameIdentity(before, sourceIdentity(input.filePath))) {
    throw new Error('原片在 Luna 视频流取证期间发生变化，已停止使用该证据');
  }

  const stream = json.streams?.[0];
  if (!stream) throw new Error('Luna 边界输入没有可读取的视频流');
  const frameValues = (json.frames ?? []).map((frame, decodeIndex) => ({
    decodeIndex,
    ptsSec: finiteNumber(frame.best_effort_timestamp_time) ?? finiteNumber(frame.pts_time),
    durationSec: finiteNumber(frame.pkt_duration_time),
  })).filter((frame): frame is { decodeIndex: number; ptsSec: number; durationSec: number | null } =>
    frame.ptsSec !== null && frame.ptsSec >= 0)
    .sort((left, right) => left.ptsSec - right.ptsSec || left.decodeIndex - right.decodeIndex);
  if (!frameValues.length) throw new Error('Luna 边界输入没有可解码的视频画面');

  const sourceStartUs = Math.round(frameValues[0].ptsSec * US);
  const sourceLastUs = Math.round(frameValues.at(-1)!.ptsSec * US);
  const deltas = frameValues.slice(1).map((frame, index) =>
    Math.round(frame.ptsSec * US) - Math.round(frameValues[index].ptsSec * US))
    .filter(delta => delta > 0);
  const medianDeltaUs = median(deltas);
  const lastPacketDurationUs = frameValues.at(-1)!.durationSec !== null
    ? Math.round(frameValues.at(-1)!.durationSec! * US) : 0;
  const lastDurationUs = Math.max(1, medianDeltaUs, lastPacketDurationUs);
  const decodedEndUs = sourceLastUs + Math.max(1, lastDurationUs || medianDeltaUs || 1);
  const streamDurationUs = finiteNumber(stream.duration) !== null
    ? Math.max(1, Math.round(finiteNumber(stream.duration)! * US)) : null;
  const durationUs = streamDurationUs !== null
    ? Math.min(streamDurationUs, decodedEndUs - sourceStartUs)
    : decodedEndUs - sourceStartUs;
  if (!(durationUs > 0)) throw new Error('Luna 边界输入的视频流时长无效');

  const frames: LunaPreparedFrame[] = frameValues.map((frame, index) => ({
    sourceIndex: index,
    frameId: `F${String(index).padStart(6, '0')}`,
    timeUs: Math.max(0, Math.round(frame.ptsSec * US) - sourceStartUs),
    sourcePtsUs: Math.round(frame.ptsSec * US),
  })).filter(frame => frame.timeUs < durationUs);
  if (!frames.length) throw new Error('Luna 边界输入没有落在真实视频流时长内的画面');
  frames[0].timeUs = 0;

  const minDelta = deltas.length ? Math.min(...deltas) : 0;
  const maxDelta = deltas.length ? Math.max(...deltas) : 0;
  const variableFrameRate = deltas.length > 1 && maxDelta - minDelta > 5_000;
  const timing: LunaVideoTiming = {
    containerStartUs: finiteNumber(stream.start_time) !== null
      ? Math.round(finiteNumber(stream.start_time)! * US) : null,
    sourceStartUs,
    sourceEndUs: sourceStartUs + durationUs,
    durationUs,
    firstFrameSourcePtsUs: frames[0].sourcePtsUs,
    lastFrameSourcePtsUs: frames.at(-1)!.sourcePtsUs,
    frameRate: fraction(stream.avg_frame_rate) ?? fraction(stream.r_frame_rate),
    variableFrameRate,
    frameCount: frames.length,
    timeBase: stream.time_base?.trim() || null,
    width: Number(stream.width) || 0,
    height: Number(stream.height) || 0,
  };
  input.signal?.throwIfAborted();
  return { timing, frames, source: sourceIdentity(input.filePath) };
}
