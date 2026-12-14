/**
 * 原片的计时基准。
 *
 * 相机原片的音轨常常比画面长（例如画面 5.485 秒、容器和音轨约 6.044 秒）。
 * 「画面能不能取到某个出点」只能看视频流时长；「这段原声能不能放完」只能看音轨时长。
 * 容器时长（文件总长）只说明文件有多长，不能拿来判断画面越界。
 *
 * 画面长度按成片输出帧率向下对齐整帧：排时间和渲染取段都用 25 fps 的完整帧，
 * 对齐后的值才是素材真实存在的最后一帧。
 */
import type { VideoMediaProbe } from '../ffmpeg.ts';
import { FINAL_EDIT_FPS } from '../media-core/render-contract.ts';

/** 时长核验口径版本；口径变化时同时升这个版本，让旧结果按新口径重验一次。 */
export const MEDIA_DURATION_BASIS_VERSION = 'formula-media-duration-basis/1' as const;

const FRAME_US = 1_000_000 / FINAL_EDIT_FPS;

export interface MediaDurationBases {
  /** 容器时长（文件总长）；只用于显示和兼容旧记录。 */
  containerUs: number;
  /** 画面可用长度：视频流时长，按输出帧率向内对齐整帧。 */
  pictureUs: number;
  /** 原声可用长度：第一条音轨时长；没有音轨时为 0。 */
  audioUs: number;
  /** 画面长度是否来自视频流；false 表示 ffprobe 读不到、回退容器时长。 */
  pictureFromStream: boolean;
  /** 原声长度是否来自音轨；false 表示没有音轨或读不到。 */
  audioFromStream: boolean;
}

function positiveDuration(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** 向下取整到完整输出帧；素材末尾不足一帧的部分取不到。 */
export function alignPictureDurationUs(durationUs: number, fps: number = FINAL_EDIT_FPS): number {
  if (!Number.isFinite(durationUs) || durationUs <= 0) return 0;
  const frameUs = 1_000_000 / fps;
  return Math.floor(durationUs / frameUs) * frameUs;
}

export function mediaDurationBases(
  media: Pick<VideoMediaProbe, 'durationUs' | 'videoDurationUs' | 'audioDurationUs' | 'hasAudio' | 'videoDurationSource' | 'audioDurationSource'>,
): MediaDurationBases {
  const containerUs = positiveDuration(media.durationUs) ?? 0;
  const streamVideoUs = positiveDuration(media.videoDurationUs);
  const streamAudioUs = positiveDuration(media.audioDurationUs);
  return {
    containerUs,
    pictureUs: alignPictureDurationUs(streamVideoUs ?? containerUs),
    // 明确没有音轨时是 0；只有旧记录缺 hasAudio 才回退容器时长。
    audioUs: media.hasAudio === false ? 0 : streamAudioUs ?? containerUs,
    pictureFromStream: streamVideoUs !== undefined && media.videoDurationSource !== 'container',
    audioFromStream: streamAudioUs !== undefined && media.audioDurationSource !== 'container',
  };
}

/**
 * 冻结依据里记的时长可能来自任一口径（历史记录混用容器、画面流和音轨）。
 * 原片身份（内容指纹 + 文件身份）没变时，同一个文件的每条基准都能对上；
 * 三条都对不上才说明原片真的变了。
 */
export function matchesFrozenDuration(bases: MediaDurationBases, frozenUs: number | undefined): boolean {
  if (frozenUs === undefined) return true;
  if (!Number.isSafeInteger(frozenUs) || frozenUs <= 0) return false;
  if (frozenUs === bases.containerUs || frozenUs === bases.audioUs) return true;
  // 画面长度按整帧对齐，原始视频流时长与对齐值允许一帧以内的取整差。
  return Math.abs(frozenUs - bases.pictureUs) <= FRAME_US;
}

export interface MediaAssetLabel {
  assetId: string;
  /** 素材编号，如 M39；没有就用文件名。 */
  logicalCode?: string | null;
  /** 原片文件名；和编号一起标明是哪份素材。 */
  fileName?: string | null;
  /**
   * 脚本里写的预估时长：只在提示里说明这条成片本来打算做多长，
   * 不参与原片越界判断——原片够不够长只看视频流和音轨。
   */
  estimatedDurationUs?: number | null;
}

export interface MediaRangeContext extends MediaAssetLabel {
  range: { inUs: number; outUs: number };
}

const seconds = (us: number): string => (Math.max(0, us) / 1_000_000).toFixed(3);

function assetLabel(context: MediaAssetLabel): string {
  const code = context.logicalCode?.trim();
  const name = context.fileName?.trim();
  if (code && name && code !== name) return `${code}（${name}）`;
  if (code || name) return code || name!;
  return context.assetId;
}

function lengthText(bases: MediaDurationBases): string {
  return bases.audioUs > 0 ? `音轨 ${seconds(bases.audioUs)} 秒` : '没有音轨';
}

/** 脚本预估时长档：脚本登记了才写出来，只作说明，不参与越界判断。 */
function estimatedText(context: MediaAssetLabel): string {
  const estimated = context.estimatedDurationUs;
  return typeof estimated === 'number' && Number.isFinite(estimated) && estimated > 0
    ? `，脚本预估 ${seconds(estimated)} 秒` : '';
}

/** 画面取段越出视频流时返回可定位的中文提示；合法返回 null。 */
export function pictureRangeViolation(bases: MediaDurationBases, context: MediaRangeContext): string | null {
  const { inUs, outUs } = context.range;
  if (Number.isSafeInteger(inUs) && Number.isSafeInteger(outUs) && inUs >= 0 && inUs < outUs && outUs <= bases.pictureUs) return null;
  return `素材 ${assetLabel(context)} 画面越界：所选 ${seconds(inUs)}–${seconds(outUs)} 秒，`
    + `画面只有 ${seconds(bases.pictureUs)} 秒（${lengthText(bases)}${estimatedText(context)}）；`
    + '请重试核验、换镜或恢复原声。';
}

/** 原声取段越出音轨时返回可定位的中文提示；合法返回 null。 */
export function sourceAudioRangeViolation(bases: MediaDurationBases, context: MediaRangeContext): string | null {
  const { inUs, outUs } = context.range;
  if (bases.audioUs <= 0) {
    return `素材 ${assetLabel(context)} 没有音轨，不能使用原声：所选 ${seconds(inUs)}–${seconds(outUs)} 秒`
      + `（画面 ${seconds(bases.pictureUs)} 秒${estimatedText(context)}）；`
      + '请重试核验、换镜或改用配音。';
  }
  if (Number.isSafeInteger(inUs) && Number.isSafeInteger(outUs) && inUs >= 0 && inUs < outUs && outUs <= bases.audioUs) return null;
  return `素材 ${assetLabel(context)} 原声越界：所选 ${seconds(inUs)}–${seconds(outUs)} 秒，`
    + `音轨只有 ${seconds(bases.audioUs)} 秒（画面 ${seconds(bases.pictureUs)} 秒${estimatedText(context)}）；`
    + '请重试核验、换镜或恢复原声。';
}

/** 冻结时长与原片对不上时的中文提示：把各档长度都写出来，方便判断换个口径还是原片真变了。 */
export function frozenDurationMismatch(context: MediaAssetLabel, bases: MediaDurationBases,
  frozenUs: number | undefined): string {
  return `素材 ${assetLabel(context)} 的原片时长与排时间不一致：冻结 ${frozenUs === undefined ? '未记录' : `${seconds(frozenUs)} 秒`}，`
    + `画面 ${seconds(bases.pictureUs)} 秒，${lengthText(bases)}${estimatedText(context)}；`
    + '请重试核验、换镜或恢复原声。';
}
