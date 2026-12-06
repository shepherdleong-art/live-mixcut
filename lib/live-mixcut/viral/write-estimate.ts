/**
 * 「写脚本」运行前的预估：调用次数和大概时间。
 *
 * 单独放一个模块，因为界面要 import 它；这里不能带数据库、Node 内置模块或服务端适配器，
 * 否则客户端打包会把整条运行链路拖进浏览器。
 *
 * 口径：缓存全命中时每条只发 1 次首稿；冷模板/冷卖点筛选按实际准备次数另加；
 * 硬门禁修补最多每条再加 1 次。默认从 4 路自适应并发起步。
 */
import type { ViralPlatform } from './platforms.ts';

/** 缓存全命中且首稿合格时，每条只需 1 次首稿请求。 */
export const VIRAL_WRITE_ESTIMATED_CALLS_PER_COPY = 1;
/** 每条文案最多出几份（对应数据库里的 ordinal + 1）。 */
export const VIRAL_WRITE_MAX_COPIES_PER_SCRIPT = 3;
/** 一次最多写多少条文案。 */
export const VIRAL_WRITE_MAX_SCRIPTS = 50;
/** 写文案默认从 4 路起步，由供应商自适应调速器逐步提升。 */
export const VIRAL_WRITE_DEFAULT_CONCURRENCY = 4;
/** 自适应调速上限。 */
export const VIRAL_WRITE_MAX_CONCURRENCY = 12;
/** 预估每次文本调用按多少秒算（包含排队）。 */
export const VIRAL_WRITE_ESTIMATED_SECONDS_PER_CALL = 20;

export interface ViralWriteEstimateInput {
  /** 每个平台写几条文案；没选的平台不传或 0。 */
  platformCounts: Partial<Record<ViralPlatform, number>>;
  /** 每条出几份（只影响产出行数，不增加模型调用）。 */
  copies: number;
  /** 批内本机当前可用的供应商并发；不传按默认 4 路。 */
  providerConcurrency?: number;
  /** 冷模板结构拆解次数；由调用方按缓存实况传入。 */
  coldTemplateCount?: number;
  /** 冷卖点筛选次数；由调用方按模板、候选卖点和素材条件传入。 */
  coldPointFilterCount?: number;
}

export interface ViralWriteEstimate {
  /** 这次要写的文案条数。 */
  scriptCount: number;
  /** 产出脚本行数 = 文案条数 × 份数。 */
  outputCount: number;
  /** 预估文本调用次数。 */
  estimatedCalls: number;
  /** 首稿请求。 */
  draftCalls: number;
  /** 冷缓存准备请求。 */
  preparationCalls: number;
  /** 若硬门禁触发，最多增加的局部修补数。 */
  maximumRepairCalls: number;
  /** 首稿 + 准备 + 每条最多一次修补的上限。 */
  maximumCalls: number;
  /** 预估耗时（秒）。 */
  estimatedSeconds: number;
  /** 本次估算采用的供应商并发。 */
  concurrency: number;
  /** 预估文案条数是否超过单次上限。 */
  overLimit: boolean;
}

export function estimateViralWriteRun(input: ViralWriteEstimateInput): ViralWriteEstimate {
  const scriptCount = Object.values(input.platformCounts ?? {})
    .reduce((sum, count) => sum + Math.max(0, Math.floor(Number(count) || 0)), 0);
  const copies = Math.max(1, Math.min(VIRAL_WRITE_MAX_COPIES_PER_SCRIPT, Math.floor(Number(input.copies) || 1)));
  const concurrency = Math.max(1, Math.min(VIRAL_WRITE_MAX_CONCURRENCY,
    Math.floor(Number(input.providerConcurrency) || VIRAL_WRITE_DEFAULT_CONCURRENCY)));
  const draftCalls = scriptCount * VIRAL_WRITE_ESTIMATED_CALLS_PER_COPY;
  const preparationCalls = Math.max(0, Math.floor(Number(input.coldTemplateCount) || 0))
    + Math.max(0, Math.floor(Number(input.coldPointFilterCount) || 0));
  const estimatedCalls = draftCalls + preparationCalls;
  const maximumRepairCalls = scriptCount;
  const estimatedSeconds = Math.ceil(
    estimatedCalls * VIRAL_WRITE_ESTIMATED_SECONDS_PER_CALL / concurrency,
  );
  return {
    scriptCount,
    outputCount: scriptCount * copies,
    estimatedCalls,
    draftCalls,
    preparationCalls,
    maximumRepairCalls,
    maximumCalls: estimatedCalls + maximumRepairCalls,
    estimatedSeconds,
    concurrency,
    overLimit: scriptCount > VIRAL_WRITE_MAX_SCRIPTS,
  };
}
