import fs from 'node:fs';
import {
  isQuarterTurnDisplayMatrix, resolveFfprobePath, spawnMediaProcess,
} from '../../ffmpeg.ts';
import type { LunaPreparedFrame } from './sampling.ts';

const US = 1_000_000;
const FFPROBE_STREAM_TIMEOUT_MS = 30_000;
// Demuxed packet timestamps avoid full CPU video decoding (40x faster on 4K/50fps sources).
const FFPROBE_PACKET_TIMEOUT_MS = 60_000;
// Fallback full-frame decode when a container lacks usable packet PTS.
const FFPROBE_FRAME_TIMEOUT_MS = 180_000;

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
  analysisProfile?: string;
  timing: LunaVideoTiming;
  frames: LunaPreparedFrame[];
  source: LunaSourceIdentity;
}

interface ProbeStream {
  start_time?: string;
  duration?: string;
  nb_frames?: string;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  time_base?: string;
  width?: number;
  height?: number;
  tags?: { rotate?: string };
  side_data_list?: Array<{ side_data_type?: string; rotation?: number | string; displaymatrix?: string }>;
}

interface ProbeFrame {
  best_effort_timestamp_time?: string;
  pts_time?: string;
  pkt_duration_time?: string;
}

interface ProbePacket {
  pts_time?: string;
  duration_time?: string;
}

interface ProbeJson {
  streams?: ProbeStream[];
  format?: { duration?: string };
  frames?: ProbeFrame[];
  packets?: ProbePacket[];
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

async function readPacketProbeJson(filePath: string, signal?: AbortSignal): Promise<ProbeJson> {
  signal?.throwIfAborted();
  const args = [
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_streams',
    '-show_packets',
    '-show_entries',
    'stream=start_time,duration,nb_frames,avg_frame_rate,r_frame_rate,time_base,width,height:format=duration:packet=pts_time,duration_time',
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
      finish(new Error(`Luna 视频流取证超时（${FFPROBE_PACKET_TIMEOUT_MS}ms）`));
    }, FFPROBE_PACKET_TIMEOUT_MS);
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
      finish(new Error(`Luna 视频流取证超时（${FFPROBE_FRAME_TIMEOUT_MS}ms）`));
    }, FFPROBE_FRAME_TIMEOUT_MS);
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

async function readStreamProbeJson(filePath: string, signal?: AbortSignal,
  includePackets = false): Promise<ProbeJson> {
  signal?.throwIfAborted();
  const args = [
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_streams',
    ...(includePackets ? ['-show_packets'] : []),
    '-show_entries',
    `stream=start_time,duration,nb_frames,avg_frame_rate,r_frame_rate,time_base,width,height:stream_side_data=side_data_type,rotation,displaymatrix:stream_tags=rotate:format=duration${includePackets ? ':packet=pts_time,duration_time' : ''}`,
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
      finish(new Error(`Luna 视频流时长取证超时（${FFPROBE_STREAM_TIMEOUT_MS}ms）`));
    }, FFPROBE_STREAM_TIMEOUT_MS);
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-4000); });
    child.once('error', error => finish(error));
    child.once('close', code => {
      if (signal?.aborted) { finish(abortError()); return; }
      if (code !== 0) {
        finish(new Error(`Luna 视频流时长取证失败（ffprobe ${code}）：${stderr.slice(-1200)}`));
        return;
      }
      try {
        JSON.parse(stdout);
        finish();
      } catch {
        finish(new Error('Luna 视频流时长取证失败：ffprobe 未返回有效 JSON'));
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

export interface LunaVideoStreamTiming {
  containerStartUs: number | null;
  sourceStartUs: number;
  sourceEndUs: number;
  durationUs: number;
  frameRate: number | null;
  variableFrameRate: boolean | null;
  frameCount: number;
  timeBase: string | null;
  width: number;
  height: number;
  /**
   * 显示方向：能独立还原的直角旋转。ffmpeg 软解会自动按 display matrix 旋转，
   * 但把帧留在显存的硬件解码不会；硬件路径要自己补这一下。
   * 镜像或矩阵无法确认时是 null（此时只能软解，不能猜方向）。
   */
  rotation: 0 | 90 | 180 | 270 | null;
}

/** display matrix 只有纯直角旋转块时才可单用角度还原；镜像也会报同一个角度。 */
function streamRotation(stream: ProbeStream): 0 | 90 | 180 | 270 | null {
  const matrix = stream.side_data_list?.find(item =>
    item.side_data_type === 'Display Matrix' || item.rotation !== undefined);
  const raw = matrix?.rotation ?? stream.tags?.rotate;
  const degrees = raw === undefined || raw === null || raw === '' ? NaN : Number(raw);
  if (!Number.isFinite(degrees)) return 0;
  const normalized = ((Math.round(degrees) % 360) + 360) % 360;
  if (normalized !== 0 && normalized !== 90 && normalized !== 180 && normalized !== 270) return null;
  const quarterTurn = !matrix || isQuarterTurnDisplayMatrix(matrix.displaymatrix);
  return quarterTurn ? normalized : null;
}

/** Probe only the first video stream; never let a longer audio track extend the usable end. */
export async function probeLunaVideoStreamTiming(input: {
  filePath: string;
  signal?: AbortSignal;
}): Promise<LunaVideoStreamTiming> {
  input.signal?.throwIfAborted();
  const before = sourceIdentity(input.filePath);
  let json = await readStreamProbeJson(input.filePath, input.signal);
  input.signal?.throwIfAborted();
  if (!sameIdentity(before, sourceIdentity(input.filePath))) {
    throw new Error('原片在 Luna 视频流时长取证期间发生变化，已停止使用该证据');
  }
  const stream = json.streams?.[0];
  if (!stream) throw new Error('Luna 边界输入没有可读取的视频流');

  const declaredDuration = finiteNumber(stream.duration);
  let durationUs = declaredDuration !== null && declaredDuration > 0
    ? Math.round(declaredDuration * US) : null;
  const containerStartUs = finiteNumber(stream.start_time) !== null
    ? Math.round(finiteNumber(stream.start_time)! * US) : null;
  let sourceStartUs = containerStartUs ?? 0;
  if (durationUs === null) {
    json = await readStreamProbeJson(input.filePath, input.signal, true);
    input.signal?.throwIfAborted();
    if (!sameIdentity(before, sourceIdentity(input.filePath))) {
      throw new Error('原片在 Luna 视频流时长取证期间发生变化，已停止使用该证据');
    }
    const packets = (json.packets ?? []).map(packet => ({
      ptsUs: finiteNumber(packet.pts_time),
      durationUs: finiteNumber(packet.duration_time),
    })).filter((packet): packet is { ptsUs: number; durationUs: number | null } => packet.ptsUs !== null)
      .sort((left, right) => left.ptsUs - right.ptsUs);
    if (!packets.length) throw new Error('Luna 边界输入没有可读取的视频包时间');
    sourceStartUs = Math.round(packets[0].ptsUs * US);
    const last = packets.at(-1)!;
    const lastDuration = last.durationUs ?? (packets.length > 1
      ? last.ptsUs - packets[packets.length - 2].ptsUs : 0);
    durationUs = Math.max(1, Math.round((last.ptsUs + lastDuration) * US) - sourceStartUs);
  }
  if (!(durationUs > 0)) throw new Error('Luna 边界输入的视频流时长无效');
  const frameCount = Number.parseInt(stream.nb_frames ?? '', 10);
  return {
    containerStartUs,
    sourceStartUs,
    sourceEndUs: sourceStartUs + durationUs,
    durationUs,
    frameRate: fraction(stream.avg_frame_rate) ?? fraction(stream.r_frame_rate),
    variableFrameRate: null,
    frameCount: Number.isSafeInteger(frameCount) && frameCount > 0 ? frameCount : 0,
    timeBase: stream.time_base?.trim() || null,
    width: Number(stream.width) || 0,
    height: Number(stream.height) || 0,
    rotation: streamRotation(stream),
  };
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
  packetsOnly?: boolean;
  signal?: AbortSignal;
}): Promise<LunaPreparedVideo> {
  input.signal?.throwIfAborted();
  const before = sourceIdentity(input.filePath);
  let json = await readPacketProbeJson(input.filePath, input.signal);
  input.signal?.throwIfAborted();
  if (!sameIdentity(before, sourceIdentity(input.filePath))) {
    throw new Error('原片在 Luna 视频流取证期间发生变化，已停止使用该证据');
  }

  let stream = json.streams?.[0];
  if (!stream) throw new Error('Luna 边界输入没有可读取的视频流');
  const packets = json.packets ?? [];
  let frameValues = packets.map((packet, decodeIndex) => ({
    decodeIndex,
    ptsSec: finiteNumber(packet.pts_time),
    durationSec: finiteNumber(packet.duration_time),
  })).filter((frame): frame is { decodeIndex: number; ptsSec: number; durationSec: number | null } =>
    frame.ptsSec !== null && frame.ptsSec >= 0)
    .sort((left, right) => left.ptsSec - right.ptsSec || left.decodeIndex - right.decodeIndex);

  // Fall back to decoded frame probing only when container packets lack usable PTS.
  const packetsComplete = packets.length > 0 && frameValues.length === packets.length;
  if (input.packetsOnly && (!packetsComplete || (Number(stream.nb_frames) > 0 && Number(stream.nb_frames) !== packets.length))) {
    throw new Error('时间映射缺少完整的 packet PTS，请重新准备代理');
  }
  if (!packetsComplete) {
    json = await readProbeJson(input.filePath, input.signal);
    input.signal?.throwIfAborted();
    if (!sameIdentity(before, sourceIdentity(input.filePath))) {
      throw new Error('原片在 Luna 视频流取证期间发生变化，已停止使用该证据');
    }
    stream = json.streams?.[0];
    if (!stream) throw new Error('Luna 边界输入没有可读取的视频流');
    frameValues = (json.frames ?? []).map((frame, decodeIndex) => ({
      decodeIndex,
      ptsSec: finiteNumber(frame.best_effort_timestamp_time) ?? finiteNumber(frame.pts_time),
      durationSec: finiteNumber(frame.pkt_duration_time),
    })).filter((frame): frame is { decodeIndex: number; ptsSec: number; durationSec: number | null } =>
      frame.ptsSec !== null && frame.ptsSec >= 0)
      .sort((left, right) => left.ptsSec - right.ptsSec || left.decodeIndex - right.decodeIndex);
  }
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
