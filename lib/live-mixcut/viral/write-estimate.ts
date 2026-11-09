/**
 * 「写脚本」运行前的预估：调用次数和大概时间。
 *
 * 单独放一个模块，因为界面要 import 它；这里不能带数据库、Node 内置模块或服务端适配器，
 * 否则客户端打包会把整条运行链路拖进浏览器。
 *
 * 口径：每条约 11 次文本调用（规格和实测），单条上限 12 次（copywriter 的硬上限）；
 * 并发 2，平均每次调用按 20 秒估，启动前给剪辑师一个大概量级。
 */
import type { ViralPlatform } from './platforms.ts';

/** 每条约 11 次文本调用（预估用；实际上限 12 次在 copywriter.ts）。 */
export const VIRAL_WRITE_ESTIMATED_CALLS_PER_COPY = 11;
/** 每条文案最多出几份（对应数据库里的 ordinal + 1）。 */
export const VIRAL_WRITE_MAX_COPIES_PER_SCRIPT = 3;
/** 一次最多写多少条文案。 */
export const VIRAL_WRITE_MAX_SCRIPTS = 50;
/** 写文案并发：2 条在飞。 */
export const VIRAL_WRITE_CONCURRENCY = 2;
/** 预估每次文本调用按多少秒算（包含排队）。 */
export const VIRAL_WRITE_ESTIMATED_SECONDS_PER_CALL = 20;

export interface ViralWriteEstimateInput {
  /** 每个平台写几条文案；没选的平台不传或 0。 */
  platformCounts: Partial<Record<ViralPlatform, number>>;
  /** 每条出几份（只影响产出行数，不增加模型调用）。 */
  copies: number;
}

export interface ViralWriteEstimate {
  /** 这次要写的文案条数。 */
  scriptCount: number;
  /** 产出脚本行数 = 文案条数 × 份数。 */
  outputCount: number;
  /** 预估文本调用次数。 */
  estimatedCalls: number;
  /** 预估耗时（秒）。 */
  estimatedSeconds: number;
  /** 预估文案条数是否超过单次上限。 */
  overLimit: boolean;
}

export function estimateViralWriteRun(input: ViralWriteEstimateInput): ViralWriteEstimate {
  const scriptCount = Object.values(input.platformCounts ?? {})
    .reduce((sum, count) => sum + Math.max(0, Math.floor(Number(count) || 0)), 0);
  const copies = Math.max(1, Math.min(VIRAL_WRITE_MAX_COPIES_PER_SCRIPT, Math.floor(Number(input.copies) || 1)));
  const estimatedCalls = scriptCount * VIRAL_WRITE_ESTIMATED_CALLS_PER_COPY;
  const estimatedSeconds = Math.ceil(
    estimatedCalls * VIRAL_WRITE_ESTIMATED_SECONDS_PER_CALL / VIRAL_WRITE_CONCURRENCY,
  );
  return {
    scriptCount,
    outputCount: scriptCount * copies,
    estimatedCalls,
    estimatedSeconds,
    overLimit: scriptCount > VIRAL_WRITE_MAX_SCRIPTS,
  };
}
