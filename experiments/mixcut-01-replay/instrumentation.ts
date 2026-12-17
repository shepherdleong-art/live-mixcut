/**
 * 工单 01 · 质量与耗时观测（纯内存，无外部依赖）。
 *
 * 记录阶段名、机器耗时、调用数、缓存命中、失败重试、费用和人工等待。
 * 不记录请求体、密钥、媒体内容或真实用户路径。
 */
export const MIXCUT_BASELINE_STAGES = [
  'material_observation', // 素材观察
  'evidence_recheck', // 补证
  'selling_point_extract', // 卖点初提及提取
  'selling_point_review', // 逐条复核
  'copywriting', // 写稿
  'line_matching', // 逐句配镜
  'voice_assignment', // 定声音
  'narration', // 配音
  'scheduling', // 排时间
  'first_reviewable', // 首条可审
  'all_reviewable', // 全部可审
  'export', // 导出
] as const;

export type MixcutBaselineStage = typeof MIXCUT_BASELINE_STAGES[number];

export interface MixcutStageSample {
  stage: MixcutBaselineStage;
  /** 机器耗时（毫秒）：各阶段实际计算/调用耗时之和。 */
  machineMs: number;
  /** 人工等待（毫秒）：阶段开始到真正有人点击/审片之间的等待；自动流程为 0。 */
  humanWaitMs: number;
  /** 模型/上游调用次数。 */
  calls: number;
  cacheHits: number;
  retries: number;
  failures: number;
  /** 费用（元）；未知/离线合成记 0，绝不编造金额。 */
  costYuan: number;
  note?: string;
}

export interface MixcutInstrumentationSnapshot {
  version: 'mixcut-01-instrumentation/1';
  stages: MixcutStageSample[];
  totals: {
    machineMs: number;
    humanWaitMs: number;
    calls: number;
    cacheHits: number;
    retries: number;
    failures: number;
    costYuan: number;
  };
  timestamps: {
    startedAt: string | null;
    firstReviewableAt: string | null;
    allReviewableAt: string | null;
    exportedAt: string | null;
  };
}

export interface MixcutInstrumentationOptions {
  /** 单调时钟，便于测试注入；默认用 performance.now。 */
  now?: () => number;
  /** 记录器只保留这些阶段；缺省记录全部。 */
  stages?: readonly MixcutBaselineStage[];
  /** 元数据时钟（ISO）；默认用 new Date。 */
  wallClock?: () => Date;
}

export class MixcutInstrumentation {
  private readonly now: () => number;
  private readonly wallClock: () => Date;
  private readonly records = new Map<MixcutBaselineStage, MixcutStageSample>();
  private readonly humanWaits = new Map<MixcutBaselineStage, number>();
  private readonly startedAt: string | null;
  private firstReviewableAt: string | null = null;
  private allReviewableAt: string | null = null;
  private exportedAt: string | null = null;

  constructor(options: MixcutInstrumentationOptions = {}) {
    this.now = options.now ?? (() => performance.now());
    this.wallClock = options.wallClock ?? (() => new Date());
    this.startedAt = this.wallClock().toISOString();
  }

  /** 同步执行并计时；记录调用、命中、重试、失败与费用。 */
  measure<T>(stage: MixcutBaselineStage, fn: () => T, options: Partial<Omit<MixcutStageSample, 'stage' | 'machineMs'>> = {}): T {
    const started = this.now();
    try {
      const result = fn();
      this.record(stage, this.now() - started, options);
      return result;
    } catch (error) {
      this.record(stage, this.now() - started, { ...options, failures: (options.failures ?? 0) + 1 });
      throw error;
    }
  }

  /** 异步执行并计时（只统计异步等待，不含人工停顿）。 */
  async measureAsync<T>(stage: MixcutBaselineStage, fn: () => Promise<T>,
    options: Partial<Omit<MixcutStageSample, 'stage' | 'machineMs'>> = {}): Promise<T> {
    const started = this.now();
    try {
      const result = await fn();
      this.record(stage, this.now() - started, options);
      return result;
    } catch (error) {
      this.record(stage, this.now() - started, { ...options, failures: (options.failures ?? 0) + 1 });
      throw error;
    }
  }

  /** 直接记录一次已经测好的阶段（用于外部集成测试、离线重放或调用方自有计时）。 */
  record(stage: MixcutBaselineStage, machineMs: number, options: Partial<Omit<MixcutStageSample, 'stage' | 'machineMs'>> = {}): void {
    const existing = this.records.get(stage);
    const next: MixcutStageSample = {
      stage,
      machineMs: Math.max(0, (existing?.machineMs ?? 0) + machineMs),
      humanWaitMs: Math.max(0, (existing?.humanWaitMs ?? 0) + (options.humanWaitMs ?? 0)),
      calls: (existing?.calls ?? 0) + (options.calls ?? 0),
      cacheHits: (existing?.cacheHits ?? 0) + (options.cacheHits ?? 0),
      retries: (existing?.retries ?? 0) + (options.retries ?? 0),
      failures: (existing?.failures ?? 0) + (options.failures ?? 0),
      costYuan: round6((existing?.costYuan ?? 0) + (options.costYuan ?? 0)),
      ...(options.note ?? existing?.note ? { note: options.note ?? existing?.note } : {}),
    };
    this.records.set(stage, next);
  }

  /** 记录人工等待（毫秒），不并入机器耗时。 */
  addHumanWait(stage: MixcutBaselineStage, waitMs: number): void {
    this.humanWaits.set(stage, (this.humanWaits.get(stage) ?? 0) + Math.max(0, waitMs));
  }

  markFirstReviewable(wall?: Date): void { this.firstReviewableAt = (wall ?? this.wallClock()).toISOString(); }
  markAllReviewable(wall?: Date): void { this.allReviewableAt = (wall ?? this.wallClock()).toISOString(); }
  markExported(wall?: Date): void { this.exportedAt = (wall ?? this.wallClock()).toISOString(); }

  snapshot(): MixcutInstrumentationSnapshot {
    const stages = MIXCUT_BASELINE_STAGES.flatMap(stage => {
      const sample = this.records.get(stage);
      return sample ? [{ ...sample }] : [];
    });
    const total = (key: 'machineMs' | 'humanWaitMs' | 'calls' | 'cacheHits' | 'retries' | 'failures' | 'costYuan') =>
      stages.reduce((sum, item) => sum + item[key], 0);
    const humanWaitMs = [...this.humanWaits.values()].reduce((sum, item) => sum + item, 0);
    return {
      version: 'mixcut-01-instrumentation/1',
      stages,
      totals: {
        machineMs: Math.round(total('machineMs') * 1000) / 1000,
        humanWaitMs: Math.round(humanWaitMs * 1000) / 1000,
        calls: total('calls'),
        cacheHits: total('cacheHits'),
        retries: total('retries'),
        failures: total('failures'),
        costYuan: round6(total('costYuan')),
      },
      timestamps: {
        startedAt: this.startedAt,
        firstReviewableAt: this.firstReviewableAt,
        allReviewableAt: this.allReviewableAt,
        exportedAt: this.exportedAt,
      },
    };
  }
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

/**
 * 对一段固定的模型返回，统计“调用次数 / 已发生重试 / 命中缓存”。
 * 仅作重放工具，不访问网络。
 */
export interface MixcutModelCallStats {
  attempts: number;
  successes: number;
  failures: number;
  retries: number;
  cacheHits: number;
}

export function createModelCallStats(): MixcutModelCallStats & { retry(): void; hitCache(): void } {
  return {
    attempts: 0,
    successes: 0,
    failures: 0,
    retries: 0,
    cacheHits: 0,
    retry() { this.retries += 1; },
    hitCache() { this.cacheHits += 1; },
  };
}
