/**
 * 补镜请求的稳定标识（工单 08/09）。
 *
 * 一次补镜的「请求」是「哪处缺口 + 这次应用的素材与区间」，不是「哪处缺口」：
 * - 同一处缺口先用 A、撤销后再用 B，是两次不同的请求，不能被当成同一次请求重放；
 * - 同一份素材和区间重复点击/重复提交，仍是同一个请求，服务端按 replay 处理，
 *   不重复写核验记录、不重复出片。
 *
 * 放在不依赖数据库的独立模块里，界面和验收脚本共用同一套规则。
 */
export interface ShotGapFillRequestInput {
  gapId: string;
  assetId: string;
  inUs: number;
  outUs: number;
  /** 画面用的声音方式：静音沿用本句配音，或保留新素材原声。 */
  sound: 'mute' | 'source';
}

/** 缺口 id + 这次应用的素材、区间与声音方式；同一请求重复提交保持同一串。 */
export function formulaShotGapFillRequestKey(input: ShotGapFillRequestInput): string {
  return `shot-gap:${input.gapId}:${input.assetId}:${Math.round(input.inUs)}-${Math.round(input.outUs)}:${input.sound}`;
}
