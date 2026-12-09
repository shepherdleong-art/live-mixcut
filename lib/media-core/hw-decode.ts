/**
 * 素材宫格抽帧的硬件解码选择器。
 *
 * 这里只决定"用哪个解码器解码"，不改变任何抽帧/核验规则：`select()` 永不因为
 * 硬件不可用而抛错，探测失败、编码不兼容或运行期失败都会回退到 CPU 软解，并对
 * 失败过的硬解路径做冷却，避免一条坏素材把整批拖慢。
 *
 * 两个实测坑（本机 RTX 3060 + bundled ffmpeg 6.1.1，改写前请先读）：
 * 1. 裸加 `-hwaccel cuda` 会变慢 2.5–2.9 倍：`select`/`fps`/`scale` 都是 CPU
 *    滤镜，不指定 `-hwaccel_output_format` 时每一帧都要下载回内存。
 * 2. 必须 `-hwaccel_output_format cuda|d3d11` 且把 `hwdownload,format=nv12`
 *    放在 `select`（以及稳态分支的 `fps`）**之后**：这样只有被选中的帧才下载回内存；
 *    放到 `select` 之前会把每一帧都下载一遍，硬件解码的收益就没了。
 *    多分支滤镜图里漏写 `hwdownload` 会静默产出 0 字节灰度文件。
 */

import { resolveFfmpegPath, runFfmpeg } from '../ffmpeg.ts';
import { positiveInt } from '../positive-int.ts';

export type MaterialDecoder = 'cuda' | 'd3d11va' | 'videotoolbox' | 'cpu';

export type MaterialDecodeApplied = 'CUDA' | 'D3D11VA' | 'VIDEOTOOLBOX' | 'CPU' | '未确认';

export interface MaterialDecodePlan {
  decoder: MaterialDecoder;
  /** 传给 `-hwaccel` 的值；CPU 软解没有。 */
  hwaccel?: 'cuda' | 'd3d11va' | 'videotoolbox';
  /** 是否使用 `-hwaccel_output_format`，让 GPU 帧留在显存里直到被选中。 */
  hwOutputFormat?: 'cuda' | 'd3d11';
  /** 滤镜链是否需要在 select/fps 之后插 `hwdownload,format=nv12`。 */
  needsDownload: boolean;
  /** 解析出的 FFmpeg 路径；探测与生产必须跑同一个二进制。 */
  binaryPath?: string;
}

export const CPU_MATERIAL_DECODE_PLAN: MaterialDecodePlan = Object.freeze({
  decoder: 'cpu', needsDownload: false,
}) as MaterialDecodePlan;

const HW_SPECS: Record<Exclude<MaterialDecoder, 'cpu'>, Pick<MaterialDecodePlan, 'hwaccel' | 'hwOutputFormat' | 'needsDownload'>> = {
  cuda: { hwaccel: 'cuda', hwOutputFormat: 'cuda', needsDownload: true },
  d3d11va: { hwaccel: 'd3d11va', hwOutputFormat: 'd3d11', needsDownload: true },
  // VideoToolbox 的 -hwaccel_output_format 支持面窄；先只做 -hwaccel，帧回到内存，滤镜链不变。
  videotoolbox: { hwaccel: 'videotoolbox', needsDownload: false },
};

export function isHardwareDecoder(decoder: MaterialDecoder): boolean {
  return decoder !== 'cpu';
}

export function materialDecodePlan(decoder: MaterialDecoder, binaryPath?: string): MaterialDecodePlan {
  if (decoder === 'cpu') return binaryPath ? { ...CPU_MATERIAL_DECODE_PLAN, binaryPath } : CPU_MATERIAL_DECODE_PLAN;
  return { decoder, ...HW_SPECS[decoder], ...(binaryPath ? { binaryPath } : {}) };
}

/**
 * 平台候选顺序。`CREATIVE_STUDIO_MATERIAL_DECODER=cpu` 是排障/CI 的硬开关，
 * 与导出编码器的 `CREATIVE_STUDIO_EXPORT_ENCODER=cpu` 同形。
 */
export function materialDecodeCandidates(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
): MaterialDecoder[] {
  const override = (env.CREATIVE_STUDIO_MATERIAL_DECODER ?? '').trim().toLowerCase();
  if (override === 'cpu' || override === 'off' || override === '0' || override === 'false') return ['cpu'];
  // 显式指定硬解时按操作者意愿排在最前，Linux 也允许（排查自定义 FFmpeg 构建）。
  const preferred = override === 'cuda' || override === 'd3d11va' || override === 'videotoolbox'
    ? [override as MaterialDecoder] : [];
  const platformOrder: MaterialDecoder[] = platform === 'win32' ? ['cuda', 'd3d11va']
    : platform === 'darwin' ? ['videotoolbox'] : [];
  if (!platformOrder.length) return [...preferred, 'cpu'];
  if (preferred.length) return [...preferred, ...platformOrder.filter(item => item !== preferred[0]), 'cpu'];
  return [...platformOrder, 'cpu'];
}

/**
 * 探测命令：用真实原片解 1 帧，走与生产完全相同的 `-hwaccel*` + `hwdownload` 形状。
 * 合成 lavfi 源不能用——`-hwaccel` 对 lavfi 帧不生效，`hwdownload` 会直接报
 * 「Impossible to convert between the formats supported by the filter」（本机实测）。
 * 用 `-loglevel verbose` 才能读到 `pixfmt: cuda` 这类实际解码标记（info 级没有）。
 */
export function materialDecodeProbeArgs(decoder: Exclude<MaterialDecoder, 'cpu'>, filePath: string): string[] {
  const spec = HW_SPECS[decoder];
  return [
    '-hide_banner', '-nostdin', '-loglevel', 'verbose',
    '-hwaccel', spec.hwaccel!,
    ...(spec.hwOutputFormat ? ['-hwaccel_output_format', spec.hwOutputFormat] : []),
    '-i', filePath,
    '-vf', `select='eq(n,0)'${spec.needsDownload ? ',hwdownload,format=nv12' : ''}`,
    '-frames:v', '1', '-an', '-f', 'null', '-',
  ];
}

type DecodeFault = 'disk' | 'source' | 'permissions' | 'output' | 'hw-input' | 'unknown';

/** 与 preview-proxy/transcode.ts 的失败分类同源，去掉 nvenc（编码）相关条目。 */
const DECODE_FAULTS = [
  ['disk', /\b(?:ENOSPC|EDQUOT)\b|no space|disk (?:is )?full|disk quota exceeded|空间不足/i],
  ['source', /error (?:opening input|reading (?:input|packet)|during demuxing)|demuxing failed|input\/output error.+(?:input|demux)|原片.+(?:不可读|离线|变化)|no such file/i],
  ['permissions', /\b(?:EACCES|EPERM|EROFS)\b|permission denied|operation not permitted|access is denied|read-only file system|只读|拒绝访问/i],
  ['output', /error (?:writing (?:trailer|header|packet|output)|muxing a packet|submitting a packet to the muxer|closing (?:the )?file)|av_interleaved_write_frame|unable to re-open.+output file/i],
  ['hw-input', /failed setup for format (?:cuda|d3d11\w*|videotoolbox)|could not find matching device for native hwaccel|(?:hardware|hwaccel|nvdec|cuvid|videotoolbox).*(?:not support|unsupported|lacking|required capabilities|initiali[sz].*failed|no device)|cuda_error_(?:not_supported|invalid_value|out_of_memory|no_device|device_unavailable|device_lost)|(?:hwdownload|hwupload|scale_cuda|scale_d3d11).*(?:failed|unsupported|not supported|invalid|error)|impossible to convert between the formats supported by the filter|(?:d3d11|videotoolbox).*(?:device|session).*(?:failed|error|unavailable)|no capable devices found/i],
] as const;

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' ? error : '';
}

export function classifyMaterialDecodeFault(error: unknown): DecodeFault {
  const text = errorText(error);
  if (!text) return 'unknown';
  let best: { kind: DecodeFault; priority: number } | undefined;
  for (const [priority, [kind, pattern]] of DECODE_FAULTS.entries()) {
    if (!pattern.test(text)) continue;
    if (!best || priority < best.priority) best = { kind, priority };
  }
  return best?.kind ?? 'unknown';
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
}

/**
 * 显示方向的滤镜片段。软解时 ffmpeg 自动按 display matrix 旋转；把帧留在显存的
 * 硬件解码不会插入这个旋转，必须自己补，否则竖屏原片会被横着放进宫格。
 */
export function materialDecodeOrientationFilter(rotation: 0 | 90 | 180 | 270 | null): string {
  if (rotation === 90) return 'transpose=cclock';
  if (rotation === 270) return 'transpose=clock';
  if (rotation === 180) return 'hflip,vflip';
  return '';
}

/** 从 stderr 确认这一遍到底用的哪个解码器；这是"请求值 vs 实际值"的取证口径。 */export function readMaterialDecodeApplied(stderr: string, plan: MaterialDecodePlan): MaterialDecodeApplied {
  if (plan.decoder === 'cpu') return 'CPU';
  const declared = (pattern: RegExp): boolean => pattern.test(stderr);
  if (plan.decoder === 'cuda'
    && declared(/pixfmt:\s*cuda|format cuda chosen by get_format|using hardware decoding \(cuda\)|Using NVDEC/i)) return 'CUDA';
  if (plan.decoder === 'd3d11va'
    && declared(/pixfmt:\s*d3d11|format d3d11 chosen by get_format|using hardware decoding \(d3d11va\)|D3D11VADeviceContext/i)) return 'D3D11VA';
  if (plan.decoder === 'videotoolbox'
    && declared(/pixfmt:\s*videotoolbox|using hardware decoding \(videotoolbox\)|VideoToolbox/i)) return 'VIDEOTOOLBOX';
  // 探测过、进程成功退出，但拿不到 pixfmt 行：按请求值归类会让报告失真，标未确认。
  return '未确认';
}

export interface MaterialDecodeSelection {
  plan: MaterialDecodePlan;
  /** 请求的第一档硬解（用于取证 requested/actual 对照）。 */
  requested: MaterialDecoder;
  /** 探测/生产 stderr 确认的实际解码器；拿不到标记时是"未确认"。 */
  applied: MaterialDecodeApplied;
  /** 为什么没有用请求的硬解；空数组表示直接就是请求值。 */
  fallbacks: string[];
  probeMs?: number;
}

export interface MaterialDecodeFailure {
  /** true 表示值得用 CPU 再跑一遍（硬解不兼容、或错误无法判定归属）。 */
  retryWithCpu: boolean;
  kind: DecodeFault;
  detail: string;
}

export interface MaterialDecodeDiagnostic {
  decoder: MaterialDecoder;
  requested: MaterialDecoder;
  actualDecode: MaterialDecodeApplied;
  attempts: number;
  fallbackReasons: string[];
  probeMs?: number;
  failure?: string;
}

export interface MaterialDecodeController {
  select(input: { filePath: string; signal?: AbortSignal; timeoutMs?: number }): Promise<MaterialDecodeSelection>;
  noteSuccess(plan: MaterialDecodePlan, stderr?: string): void;
  noteFailure(plan: MaterialDecodePlan, error: unknown): MaterialDecodeFailure;
  /** 当前是否在冷却中（测试与报告用）。 */
  isCoolingDown(decoder: MaterialDecoder): boolean;
}

const PROBE_LIMIT_MS = 10_000;
const CAPABILITY_SUCCESS_MS = 300_000;
const CAPABILITY_FAILURE_MS = 60_000;
const COOLDOWN_MS = 60_000;

export function createMaterialDecodeAccelerator(deps: {
  run?: typeof runFfmpeg;
  resolvePath?: () => string;
  now?: () => number;
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  log?: (diagnostic: MaterialDecodeDiagnostic) => void;
} = {}): MaterialDecodeController {
  const run = deps.run ?? runFfmpeg;
  const resolvePath = deps.resolvePath ?? resolveFfmpegPath;
  const now = deps.now ?? Date.now;
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const log = deps.log;
  // 能力缓存按二进制分桶：CREATIVE_STUDIO_FFMPEG 可能指向任意构建，不能跨二进制复用结论。
  const capabilities = new Map<string, Map<MaterialDecoder,
    { available: boolean; expiresAt: number; applied?: MaterialDecodeApplied }>>();
  const cooldown = new Map<MaterialDecoder, number>();

  const capabilityFor = (binaryPath: string) => {
    let entry = capabilities.get(binaryPath);
    if (!entry) { entry = new Map(); capabilities.set(binaryPath, entry); }
    return entry;
  };

  const probe = async (decoder: Exclude<MaterialDecoder, 'cpu'>, binaryPath: string, filePath: string,
    signal?: AbortSignal, timeoutMs?: number): Promise<{ available: boolean; reason?: string; applied: MaterialDecodeApplied }> => {
    let stderr = '';
    const plan = materialDecodePlan(decoder, binaryPath);
    try {
      await run(materialDecodeProbeArgs(decoder, filePath), {
        binaryPath,
        signal,
        timeoutMs: Math.max(1_000, Math.min(PROBE_LIMIT_MS, timeoutMs ?? PROBE_LIMIT_MS)),
        onStderrChunk: chunk => { stderr = (stderr + chunk).slice(-200_000); },
      });
      return { available: true, applied: readMaterialDecodeApplied(stderr, plan) };
    } catch (error) {
      if (isAbort(error)) throw error;
      return { available: false, applied: '未确认',
        reason: errorText(error).replace(/\s+/g, ' ').trim().slice(0, 240) || '探测失败' };
    }
  };

  return {
    async select(input) {
      input.signal?.throwIfAborted();
      const startedAt = now();
      const binaryPath = resolvePath();
      const candidates = materialDecodeCandidates(platform, env);
      const requested = candidates.find(isHardwareDecoder) ?? 'cpu';
      const fallbacks: string[] = [];
      const table = capabilityFor(binaryPath);
      for (const decoder of candidates) {
        if (decoder === 'cpu') break;
        const coolingUntil = cooldown.get(decoder) ?? 0;
        if (coolingUntil > startedAt) {
          fallbacks.push(`${decoder} 冷却中（还剩 ${Math.ceil((coolingUntil - startedAt) / 1000)} 秒）`);
          continue;
        }
        const cached = table.get(decoder);
        const fresh = cached && cached.expiresAt > startedAt ? cached : undefined;
        let available = fresh?.available;
        let applied = fresh?.applied ?? '未确认';
        if (available === undefined) {
          const probed = await probe(decoder, binaryPath, input.filePath, input.signal, input.timeoutMs);
          table.set(decoder, { available: probed.available, applied: probed.applied,
            expiresAt: now() + (probed.available ? CAPABILITY_SUCCESS_MS : CAPABILITY_FAILURE_MS) });
          available = probed.available;
          applied = probed.applied;
          if (!probed.available) fallbacks.push(`${decoder} 探测失败${probed.reason ? `：${probed.reason}` : ''}`);
        } else if (!available) {
          fallbacks.push(`${decoder} 本机不可用（能力缓存）`);
        }
        if (!available) continue;
        const plan = materialDecodePlan(decoder, binaryPath);
        const selection: MaterialDecodeSelection = { plan, requested, applied,
          fallbacks, probeMs: now() - startedAt };
        log?.({ decoder, requested, actualDecode: applied, attempts: 1, fallbackReasons: fallbacks, probeMs: selection.probeMs });
        return selection;
      }
      const plan = materialDecodePlan('cpu', binaryPath);
      const selection: MaterialDecodeSelection = { plan, requested, applied: 'CPU',
        fallbacks, probeMs: now() - startedAt };
      log?.({ decoder: 'cpu', requested, actualDecode: 'CPU', attempts: 1, fallbackReasons: fallbacks, probeMs: selection.probeMs });
      return selection;
    },

    noteSuccess(plan, stderr) {
      if (plan.decoder === 'cpu') return;
      cooldown.delete(plan.decoder);
      if (!plan.binaryPath) return;
      const table = capabilityFor(plan.binaryPath);
      // 生产命令是 info 级日志，确认不到就保留探测时拿到的结论，绝不覆盖成"未确认"。
      const confirmed = stderr ? readMaterialDecodeApplied(stderr, plan) : '未确认';
      const applied = confirmed !== '未确认' ? confirmed : table.get(plan.decoder)?.applied ?? '未确认';
      table.set(plan.decoder, { available: true, expiresAt: now() + CAPABILITY_SUCCESS_MS, applied });
    },

    noteFailure(plan, error) {
      const kind = classifyMaterialDecodeFault(error);
      const detail = errorText(error).replace(/\s+/g, ' ').trim().slice(0, 240);
      if (plan.decoder === 'cpu') return { retryWithCpu: false, kind, detail };
      // 素材/磁盘/权限/输出问题换解码器也没用，不要重复跑一遍；也不封 GPU。
      if (kind === 'source' || kind === 'disk' || kind === 'permissions' || kind === 'output') {
        return { retryWithCpu: false, kind, detail };
      }
      cooldown.set(plan.decoder, now() + COOLDOWN_MS);
      if (plan.binaryPath) {
        capabilityFor(plan.binaryPath).set(plan.decoder, { available: false, expiresAt: now() + CAPABILITY_FAILURE_MS });
      }
      log?.({ decoder: plan.decoder, requested: plan.decoder, actualDecode: '未确认', attempts: 2,
        fallbackReasons: [`${plan.decoder} 运行失败（${kind}）回退 CPU`], failure: detail });
      // hw-input 明确是硬解不兼容；unknown 无法归属，CPU 再跑一次才能分清是素材还是 GPU。
      return { retryWithCpu: true, kind, detail };
    },

    isCoolingDown(decoder) {
      return (cooldown.get(decoder) ?? 0) > now();
    },
  };
}

/** 进程内共享一个加速器：能力缓存与冷却要跨素材、跨任务生效。 */
export const materialDecodeAccelerator = createMaterialDecodeAccelerator();

/** 本机解码独立车道大小；与在线调用并发分开配置（media-work-pool 的同名环境变量）。 */
export function materialDecodeConcurrency(env: Record<string, string | undefined> = process.env): number {
  return positiveInt(env.CREATIVE_STUDIO_MATERIAL_DECODE_CONCURRENCY, 4, 16);
}
