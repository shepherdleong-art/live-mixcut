import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

// 使用与工作台相同的 SQLite 日志模式，视觉服务由本地夹具控制。
// 恢复窗口压到 50ms：验收要的是"限流后恢复"的行为，不是硬等 60 秒。
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-analysis-pool-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
delete process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY;
delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;
process.env.CREATIVE_STUDIO_ANALYSIS_RECOVERY_MS = '50';
const db = new Database(path.join(root, 'workbench.db'));
assert.equal(path.resolve(db.name), path.join(root, 'workbench.db'));
const { closeDb } = await import('../lib/db.ts');
try {
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','素材并发');");
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { readFormulaMaterialNotes, readFormulaMaterialProgress, organizeFormulaMaterialNotes } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const {
    AdaptiveAnalysisLimiter, analysisLimiterFor, currentAnalysisConcurrency, resetAnalysisConcurrencyForTest,
    isAnalysisThrottleError, isAnalysisTransientError, ANALYSIS_CONCURRENCY_DEFAULT_MAX,
  } = await import('../lib/live-mixcut/formula/analysis-concurrency.ts');
  const { createProviderHttpError, normalizeProviderError } = await import('../lib/script-providers/error-diagnostics.ts');
  const transportFailure = normalizeProviderError(new TypeError('fetch failed'));
  assert.equal(isAnalysisTransientError(transportFailure), true);
  assert.equal(isAnalysisThrottleError(transportFailure), false);
  const exhaustedQuota = createProviderHttpError({ status: 429, body: '{"error":{"code":"insufficient_quota"}}' });
  assert.equal(isAnalysisTransientError(exhaustedQuota), false);
  const { listFormulaMaterialAnalyses } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { VIDEO_ACTION_ANALYSIS_METHOD: method } = await import('../lib/media-core/adapters/video-analysis.ts');
  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  assert.equal((await checkBatchProductionReadiness(options)).available, true);

  // ---- 自适应限流器：起步/升速/减半/下限/抖动/恢复/中止（纯单元，无等待） ----
  const clock = { now: 1_000 };
  const signal = new AbortController().signal;
  const limiter = new AdaptiveAnalysisLimiter({ initial: 4, max: 12, successStreak: 4, recoveryMs: 60_000,
    throttleDedupeMs: 0, rateLimitDelaysMs: [1_000, 2_000], jitter: () => 1, now: () => clock.now });
  assert.equal(limiter.limit, 4, '起步 4 路');
  for (let index = 0; index < 3; index += 1) limiter.success();
  assert.equal(limiter.limit, 4, '连续成功不满 4 次不升速');
  limiter.success();
  assert.equal(limiter.limit, 5, '连续 4 次成功后升一档');
  for (let index = 0; index < 40; index += 1) limiter.success();
  assert.equal(limiter.limit, 12, '升到配置上限为止');
  limiter.throttle();
  assert.equal(limiter.limit, 6, '限流减半');
  limiter.throttle();
  assert.equal(limiter.limit, 3);
  limiter.throttle();
  assert.equal(limiter.limit, 1);
  limiter.throttle();
  assert.equal(limiter.limit, 1, '减半下限是 1，不会归零');
  clock.now += 60_001;
  await limiter.acquire(signal);
  assert.equal(limiter.limit, 2, '一个恢复窗口后翻倍');
  limiter.release();
  clock.now += 60_001;
  await limiter.acquire(signal);
  limiter.release();
  assert.equal(limiter.limit, 4, '恢复到初始起步值为止');
  clock.now += 60_001;
  await limiter.acquire(signal);
  limiter.release();
  assert.equal(limiter.limit, 4, '没有新的降速不会越过初始值');

  // 一波并发请求同时 429：同一降速窗口只减半一次，避免 4→2→1 连环压到底。
  const dedupeClock = { now: 1_000 };
  const deduped = new AdaptiveAnalysisLimiter({ initial: 4, max: 12, throttleDedupeMs: 5_000, now: () => dedupeClock.now });
  deduped.throttle();
  assert.equal(deduped.limit, 2);
  dedupeClock.now += 30;
  deduped.throttle();
  assert.equal(deduped.limit, 2, '同一波 429 只减半一次');
  dedupeClock.now += 5_001;
  deduped.throttle();
  assert.equal(deduped.limit, 1, '过了降速窗口才允许再减半');

  const burst = new AdaptiveAnalysisLimiter({ initial: 4, max: 12, now: () => 0 });
  for (let index = 0; index < 32; index++) burst.success();
  burst.throttle();
  assert.equal(burst.limit, 6);
  await burst.acquire(signal);
  burst.success();
  burst.release();
  burst.throttle();
  assert.equal(burst.limit, 6, '高并发降速后夹着一次成功，同一波 429 仍只减半一次');

  // 持续 429：每次到达间隔都小于去重窗口，但总时长跨过窗口后仍必须再次减半。
  const slidingClock = { now: 10_000 };
  const sliding = new AdaptiveAnalysisLimiter({ initial: 4, max: 4, throttleDedupeMs: 1_000,
    now: () => slidingClock.now });
  for (let at = 10_000; at <= 11_200; at += 100) {
    slidingClock.now = at;
    sliding.throttle();
  }
  assert.equal(sliding.limit, 1, '去重窗口不能被每次 429 重新计时，否则永远不再减半');

  // 显式覆盖：同一供应商复用同一个实例，不分裂额度；覆盖只重置该实例的配置与自适应状态。
  const overrideClock = { now: 1_000 };
  const overrideConfig = { initial: 4, max: 12, throttleDedupeMs: 10_000, recoveryMs: 600_000,
    now: () => overrideClock.now };
  const firstShared = analysisLimiterFor('override-shared', overrideConfig);
  firstShared.throttle();
  assert.equal(firstShared.limit, 2);
  const secondShared = analysisLimiterFor('override-shared', overrideConfig);
  assert.equal(secondShared, firstShared, '传覆盖时不能重建 limiter');
  assert.equal(secondShared.limit, 4, '覆盖会在同一个实例上重新初始化自适应状态');
  assert.equal(currentAnalysisConcurrency('override-shared'), 4);
  // 不传覆盖：只复用现有实例，保留降速后的额度。
  analysisLimiterFor('keep-state', { ...overrideConfig, throttleDedupeMs: 0 }).throttle();
  assert.equal(analysisLimiterFor('keep-state').limit, 2, '不传覆盖不得重置共享额度');

  // 抖动退避：base × jitter，抖动夹在 [0.1, 2]，且不小于 50ms。
  const jittered = new AdaptiveAnalysisLimiter({ rateLimitDelaysMs: [2_000, 10_000], jitter: () => 1.5 });
  assert.equal(jittered.backoffMs(0), 3_000);
  assert.equal(jittered.backoffMs(1), 15_000);
  const slowJitter = new AdaptiveAnalysisLimiter({ rateLimitDelaysMs: [2_000], jitter: () => 0.01 });
  assert.equal(slowJitter.backoffMs(0), 200, '抖动下限 0.1 × base');
  const noDelay = new AdaptiveAnalysisLimiter({ rateLimitDelaysMs: [], jitter: () => 1 });
  assert.equal(noDelay.backoffMs(0), 0, '没有配置退避就不等待');

  // 中止：排队的 waiter 必须立刻清出，且不虚占名额。
  const blocked = new AdaptiveAnalysisLimiter({ initial: 1, max: 1 });
  const first = new AbortController();
  const second = new AbortController();
  await blocked.acquire(first.signal);
  const waiting = blocked.acquire(second.signal);
  second.abort(new Error('已停止'));
  await assert.rejects(waiting, /已停止/);
  assert.equal(blocked.activeCount, 1, '取消的 waiter 不占名额');
  blocked.release();
  await blocked.acquire(first.signal);
  assert.equal(blocked.activeCount, 1);
  blocked.release();
  assert.equal(blocked.activeCount, 0);

  // 限流判定：429、服务繁忙、超时都降速；5xx/网络中断只算瞬时，不降速。
  assert.equal(isAnalysisThrottleError(new Error('请求失败（HTTP 429）')), true);
  assert.equal(isAnalysisThrottleError(new Error('HTTP 429 rate limit exceeded')), true);
  assert.equal(isAnalysisThrottleError(new Error('请求超时（120000ms）')), true, '超时也计入降速');
  assert.equal(isAnalysisThrottleError(new Error('服务繁忙，请稍后再试')), true);
  assert.equal(isAnalysisThrottleError(new Error('upstream 500 service unavailable')), false, '5xx 不降速');
  assert.equal(isAnalysisTransientError(new Error('upstream 500 service unavailable')), true);
  assert.equal(isAnalysisTransientError(new Error('socket hang up')), true);

  const template = path.join(root, 'template.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=blue:s=32x32:r=24:d=0.4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', template]);
  const clip = fs.readFileSync(template);
  let clipNumber = 0;
  async function seedBatch(name: string, count: number) {
    const batchId = createBatchProduction(db, 'p', name, undefined, { planningMode: 'formula' });
    const assets: Array<{ id: string; bindingId: string }> = [];
    for (let index = 0; index < count; index += 1) {
      const file = path.join(root, `${name}-${index}.mp4`);
      // 标准 MP4 free box 让每条素材有独立的真实文件指纹，全部仍走正式导入和媒体探测。
      const freeBox = Buffer.alloc(12);
      freeBox.writeUInt32BE(freeBox.length, 0);
      freeBox.write('free', 4, 'ascii');
      freeBox.writeUInt32BE(++clipNumber, 8);
      fs.writeFileSync(file, Buffer.concat([clip, freeBox]));
      const id = await registerManagedCopy(db, 'p', { sourcePath: file });
      const binding = registerFormulaAssetBinding(db, 'p', batchId, { assetId: id, sourcePath: `素材/G${index + 1}_展示.mp4` });
      assets.push({ id, bindingId: binding.id });
    }
    return { batchId, assets };
  }
  const analysis = (summary: string) => ({ method, durationUs: 400_000, summary, sellingPoints: [], semanticTags: [], qualityIssues: [],
    coverFrameTimesUs: [], usableRanges: [{ startUs: 0, endUs: 400_000, qualityScore: 1 }],
    scenes: [{ startUs: 0, endUs: 400_000, description: summary, labels: [], qualityScore: 1 }], folders: [] });

  // 起步 4 路：8 条素材首轮正好 4 条在飞，之后按成功次数升速但不超过配置上限。
  const batchA = await seedBatch('并发八条', 8);
  const active = { current: 0, max: 0 };
  let releaseFirstWave!: () => void;
  const firstWave = new Promise<void>(resolve => { releaseFirstWave = resolve; });
  const releaseTimer = setTimeout(releaseFirstWave, 20_000).unref();
  const eight = { id: 'pool-vision', name: '并发视觉', model: 'pool/1', analyze: async () => {
    active.current += 1; active.max = Math.max(active.max, active.current);
    if (active.current === 4) releaseFirstWave();
    await firstWave;
    await new Promise(resolve => setTimeout(resolve, 50));
    active.current -= 1;
    return analysis('并发画面');
  } };
  let notes = readFormulaMaterialNotes(db, 'p', batchA.batchId);
  notes = await organizeFormulaMaterialNotes(db, 'p', batchA.batchId, { expectedRevision: notes.revision }, eight);
  clearTimeout(releaseTimer);
  assert(active.max >= 4, '首轮至少 4 条在飞');
  assert(active.max <= ANALYSIS_CONCURRENCY_DEFAULT_MAX, `在飞条数不超过配置上限，实际 ${active.max}`);
  assert(currentAnalysisConcurrency('pool-vision') > 4, '连续成功后在线额度升过起步 4 路');
  assert.equal(notes.run?.state, 'completed');
  assert.deepEqual(notes.run?.progress.organize, { total: 8, done: 8, failed: 0 });
  assert.deepEqual(notes.run?.progress.video, { total: 8, done: 8, failed: 0 });
  assert.equal(notes.run?.succeeded, 8);
  const progress = readFormulaMaterialProgress(db, 'p', batchA.batchId);
  assert.equal(progress.run?.state, 'completed');
  assert.deepEqual(progress.run?.progress, notes.run?.progress, '轻量进度和完整列表的计数一致');
  assert.equal(progress.run?.concurrency, currentAnalysisConcurrency('pool-vision'), '进度里能看到当前自适应额度');

  // 一条失败只记这一条，其他条照常完成；继续只补缺口。
  const batchB = await seedBatch('一条失败', 4);
  let failedCalls = 0;
  const broken = { id: 'broken-pool', name: '失败视觉', model: 'broken/1', analyze: async (input: { assetId: string }) => {
    if (input.assetId === batchB.assets[1].id) { failedCalls += 1; throw new Error('upstream 500 service unavailable'); }
    return analysis('其余照常');
  } };
  let notesB = readFormulaMaterialNotes(db, 'p', batchB.batchId);
  notesB = await organizeFormulaMaterialNotes(db, 'p', batchB.batchId, { expectedRevision: notesB.revision }, broken);
  assert.equal(failedCalls, 2, '非 429 的瞬时失败只再试一次');
  assert.equal(notesB.run?.state, 'failed');
  assert.equal(notesB.run?.succeeded, 3, '其余三条照常完成');
  assert.equal(notesB.run?.errors.length, 1);
  assert.equal(notesB.run?.errors[0].stage, 'video');
  assert.match(notesB.run!.errors[0].message, /upstream 500/);
  assert.equal(currentAnalysisConcurrency('broken-pool'), 4, '5xx 不触发降速');
  assert.equal(listFormulaMaterialAnalyses(db, 'p').size, 11, '八条加其余三条都按内容存下了分析');
  let retryCalls = 0;
  notesB = await organizeFormulaMaterialNotes(db, 'p', batchB.batchId, { expectedRevision: notesB.revision }, {
    id: 'retry-pool', name: '补缺视觉', model: 'retry/1', analyze: async () => { retryCalls += 1; return analysis('补上缺口'); },
  });
  assert.equal(retryCalls, 1, '继续只补没完成的那一条');
  assert.equal(notesB.run?.state, 'completed');
  assert.equal(notesB.run?.succeeded, 4);

  // 429：同一波 4 条一起 429 只减半一次（4→2），退避后重试成功，不再压到 1。
  const batchC = await seedBatch('限流四条', 4);
  const attempts = new Map<string, number>();
  const retryActive = { current: 0, max: 0 };
  const firstConcurrency: number[] = [];
  const retryConcurrency: number[] = [];
  // Media probes complete at different times. Synchronize the simulated responses so the
  // first four calls really form one 429 wave and the first two retries overlap.
  const firstRequests = Promise.withResolvers<void>();
  const firstRetries = Promise.withResolvers<void>();
  const waveTimeout = setTimeout(() => {
    firstRequests.resolve();
    firstRetries.resolve();
  }, 15_000);
  const limited = { id: 'limited-pool', name: '限流视觉', model: 'limited/1', analyze: async (input: { assetId: string }) => {
    const attempt = (attempts.get(input.assetId) ?? 0) + 1;
    attempts.set(input.assetId, attempt);
    if (attempt > 1) {
      retryConcurrency.push(currentAnalysisConcurrency('limited-pool'));
      retryActive.current += 1; retryActive.max = Math.max(retryActive.max, retryActive.current);
    } else {
      firstConcurrency.push(currentAnalysisConcurrency('limited-pool'));
    }
    try {
      if (attempt === 1) {
        if (firstConcurrency.length === 4) firstRequests.resolve();
        await firstRequests.promise;
        throw new Error('HTTP 429 rate limit exceeded');
      }
      if (retryActive.current === 2) firstRetries.resolve();
      await firstRetries.promise;
      return analysis('限流后成功');
    } finally { if (attempt > 1) retryActive.current -= 1; }
  } };
  let notesC = readFormulaMaterialNotes(db, 'p', batchC.batchId);
  notesC = await organizeFormulaMaterialNotes(db, 'p', batchC.batchId,
    { expectedRevision: notesC.revision, rateLimitDelaysMs: [10, 10, 10],
      analysisConcurrency: { initial: 4, max: 12, throttleDedupeMs: 10_000, recoveryMs: 600_000 } }, limited)
    .finally(() => clearTimeout(waveTimeout));
  assert.equal(notesC.run?.state, 'completed', '429 退避后全部完成');
  assert.equal(notesC.run?.succeeded, 4);
  assert([...attempts.values()].every(value => value === 2), '每条只重试一次');
  assert.equal(firstConcurrency[0], 4, '首个请求仍然走起步 4 路');
  assert(retryConcurrency.length === 4 && retryConcurrency.every(value => value === 2),
    `429 减半后重试按 2 路走，实际 ${retryConcurrency.join(',')}`);
  assert.equal(retryActive.max, 2, '减半后同时只有 2 条重试在飞');

  // 恢复：一个恢复窗口后额度翻倍回到初始值。
  const batchR = await seedBatch('限流恢复', 1);
  const seenRecovery: number[] = [];
  const modelR = { id: 'recovery-pool', name: '恢复视觉', model: 'recovery/1', analyze: async () => {
    seenRecovery.push(currentAnalysisConcurrency('recovery-pool'));
    if (seenRecovery.length === 1) throw new Error('HTTP 429 rate limit exceeded');
    return analysis('恢复后完成');
  } };
  let notesR = readFormulaMaterialNotes(db, 'p', batchR.batchId);
  notesR = await organizeFormulaMaterialNotes(db, 'p', batchR.batchId,
    { expectedRevision: notesR.revision, rateLimitDelaysMs: [200], analysisConcurrency: { initial: 4, max: 12 } }, modelR);
  assert.equal(notesR.run?.state, 'completed');
  assert.equal(notesR.run?.succeeded, 1);
  assert.equal(seenRecovery[0], 4);
  assert.equal(seenRecovery[1], 4, '退避等待跨过恢复窗口后额度翻倍回到初始值');

  // 跨任务共享额度：同一供应商第二次运行沿用第一次降速后的额度。
  const batchS1 = await seedBatch('共享额度一', 2);
  let sharedThrottled = false;
  const sharedFirst = { id: 'shared-quota', name: '共享视觉', model: 'shared/1', analyze: async (input: { assetId: string }) => {
    if (input.assetId === batchS1.assets[0].id && !sharedThrottled) {
      sharedThrottled = true;
      throw new Error('HTTP 429 rate limit exceeded');
    }
    return analysis('共享额度');
  } };
  let notesS1 = readFormulaMaterialNotes(db, 'p', batchS1.batchId);
  // 恢复窗口拉长到 10 分钟：这里要验"跨任务共享降速"，不是"恢复"。
  notesS1 = await organizeFormulaMaterialNotes(db, 'p', batchS1.batchId,
    { expectedRevision: notesS1.revision, rateLimitDelaysMs: [5, 5, 5],
      analysisConcurrency: { initial: 4, max: 12, throttleDedupeMs: 10_000, recoveryMs: 600_000 } }, sharedFirst);
  assert.equal(notesS1.run?.succeeded, 2);
  assert.equal(currentAnalysisConcurrency('shared-quota'), 2, '第一次任务被限流后额度减半');
  const batchS2 = await seedBatch('共享额度二', 1);
  let sharedSeen = 0;
  const sharedSecond = { id: 'shared-quota', name: '共享视觉', model: 'shared/1', analyze: async () => {
    sharedSeen = currentAnalysisConcurrency('shared-quota');
    return analysis('共享额度');
  } };
  let notesS2 = readFormulaMaterialNotes(db, 'p', batchS2.batchId);
  notesS2 = await organizeFormulaMaterialNotes(db, 'p', batchS2.batchId, { expectedRevision: notesS2.revision }, sharedSecond);
  assert.equal(notesS2.run?.succeeded, 1);
  assert.equal(sharedSeen, 2, '同一供应商的第二个任务沿用降速后的额度');
  assert.equal(analysisLimiterFor('shared-quota').limit, currentAnalysisConcurrency('shared-quota'));

  // 重启恢复：清空进程内状态后回到初始 4 路。
  resetAnalysisConcurrencyForTest();
  assert.equal(currentAnalysisConcurrency('shared-quota'), 4, '重启后不保留上一轮降速状态');

  // 停止：abort 后排队 waiter 全部释放，不再发请求，运行标记为 cancelled。
  const batchE4 = await seedBatch('停止分析', 6);
  const stopActive = { current: 0, max: 0, calls: 0 };
  let notifyStarted!: () => void;
  const startedOnce = new Promise<void>(resolve => { notifyStarted = resolve; });
  const stopper = { id: 'stop-pool', name: '停止视觉', model: 'stop/1',
    analyze: async (input: { signal: AbortSignal }): Promise<never> => {
    stopActive.calls += 1;
    stopActive.current += 1;
    stopActive.max = Math.max(stopActive.max, stopActive.current);
    if (stopActive.current >= 4) notifyStarted();
    try {
      await new Promise<never>((_resolve, reject) => {
        input.signal.addEventListener('abort', () => reject(input.signal.reason), { once: true });
      });
    } finally { stopActive.current -= 1; }
    throw new Error('停止后不应再返回画面分析');
  } };
  const stopController = new AbortController();
  let notesStop = readFormulaMaterialNotes(db, 'p', batchE4.batchId);
  const stopping = organizeFormulaMaterialNotes(db, 'p', batchE4.batchId,
    { expectedRevision: notesStop.revision, signal: stopController.signal }, stopper);
  await startedOnce;
  stopController.abort(new Error('用户停止'));
  notesStop = await stopping;
  assert.equal(notesStop.run?.state, 'cancelled');
  assert.equal(stopActive.calls, 4, '停止后不再发出新的模型请求');
  assert.equal(analysisLimiterFor('stop-pool').activeCount, 0, '停止后没有残留占位的上游调用');

  // 单条超时只影响这一条，不再有整轮总超时。
  const batchD = await seedBatch('单条超时', 2);
  let timeoutCalls = 0;
  const hanging = { id: 'hanging-pool', name: '超时视觉', model: 'hanging/1', analyze: async (input: { assetId: string; signal: AbortSignal }) => {
    if (input.assetId !== batchD.assets[0].id) return analysis('另一条正常');
    timeoutCalls += 1;
    return new Promise<never>((_resolve, reject) => {
      input.signal.addEventListener('abort', () => reject(input.signal.reason), { once: true });
    });
  } };
  let notesD = readFormulaMaterialNotes(db, 'p', batchD.batchId);
  notesD = await organizeFormulaMaterialNotes(db, 'p', batchD.batchId, { expectedRevision: notesD.revision, visionTimeoutMs: 1_000 }, hanging);
  assert.equal(timeoutCalls, 1, '超时后不再重试');
  assert.equal(notesD.run?.state, 'failed');
  assert.equal(notesD.run?.succeeded, 1, '另一条照常完成');
  assert.match(notesD.run!.errors[0].message, /超过 1 秒/);

  // 单条超时覆盖核验等待，但不能取消共享核验；释放后下一轮可复用同一 Promise。
  const batchV = await seedBatch('核验超时', 1);
  const assetV = batchV.assets[0];
  const { listAssetSources: listSourcesV, resolveSourceFilePath: resolvePathV } = await import('../lib/live-mixcut/media-catalog.ts');
  const managedV = listSourcesV(db, assetV.id).find(source => source.sourceKind === 'managed')!;
  const managedPathV = resolvePathV(managedV.locationJson);
  const originalStreamV = fs.createReadStream;
  let blockHashV = true;
  let hashStreamsV = 0;
  let notifyHashV!: () => void;
  let releaseHashV!: () => void;
  const hashStartedV = new Promise<void>(resolve => { notifyHashV = resolve; });
  const hashReleaseV = new Promise<void>(resolve => { releaseHashV = resolve; });
  let visionCallsV = 0;
  try {
    (fs as unknown as { createReadStream: typeof fs.createReadStream }).createReadStream = ((file: fs.PathLike,
      options?: Parameters<typeof fs.createReadStream>[1]) => {
      if (String(file) === managedPathV && blockHashV) {
        hashStreamsV += 1;
        return (async function* () {
          notifyHashV();
          await hashReleaseV;
          for await (const chunk of originalStreamV(file, options)) yield chunk;
        })();
      }
      return originalStreamV(file, options);
    }) as typeof fs.createReadStream;
    const modelV = { id: 'verification-timeout', name: '核验超时', model: 'verify/1', analyze: async () => {
      visionCallsV += 1;
      return analysis('核验完成');
    } };
    let notesV = readFormulaMaterialNotes(db, 'p', batchV.batchId);
    const firstRunV = organizeFormulaMaterialNotes(db, 'p', batchV.batchId,
      { expectedRevision: notesV.revision, visionTimeoutMs: 60 }, modelV);
    await hashStartedV;
    notesV = await firstRunV;
    assert.equal(notesV.run?.state, 'failed');
    assert.equal(visionCallsV, 0, '核验等待超时时还没调用画面模型');
    assert.match(notesV.run!.errors[0].message, /画面分析超过 1 秒/);
    blockHashV = false;
    releaseHashV();
    notesV = await organizeFormulaMaterialNotes(db, 'p', batchV.batchId, { expectedRevision: notesV.revision }, modelV);
    assert.equal(notesV.run?.state, 'completed', '单条超时没有取消共享核验，后续运行仍能完成');
    assert.equal(visionCallsV, 1);
    assert.equal(hashStreamsV, 1, '两轮等待共享同一次文件哈希');
  } finally {
    blockHashV = false;
    releaseHashV();
    (fs as unknown as { createReadStream: typeof fs.createReadStream }).createReadStream = originalStreamV;
  }

  // 同一素材本轮只核验一次：托管副本一次 SHA-256 + 文件身份复核。
  const batchF = await seedBatch('同轮核验', 1);
  const assetF = batchF.assets[0];
  registerFormulaAssetBinding(db, 'p', batchF.batchId, { assetId: assetF.id, sourcePath: '素材/G1_第二份.mp4' });
  const { listAssetSources, resolveSourceFilePath } = await import('../lib/live-mixcut/media-catalog.ts');
  const managed = listAssetSources(db, assetF.id).find(source => source.sourceKind === 'managed')!;
  const managedPath = resolveSourceFilePath(managed.locationJson);
  const hashedPaths: string[] = [];
  const originalCreateReadStream = fs.createReadStream;
  (fs as unknown as { createReadStream: typeof fs.createReadStream }).createReadStream = ((file: fs.PathLike,
    options?: Parameters<typeof fs.createReadStream>[1]) => {
    hashedPaths.push(String(file));
    return originalCreateReadStream(file, options);
  }) as typeof fs.createReadStream;
  try {
    let notesF = readFormulaMaterialNotes(db, 'p', batchF.batchId);
    notesF = await organizeFormulaMaterialNotes(db, 'p', batchF.batchId, { expectedRevision: notesF.revision }, {
      id: 'once-vision', name: '一次核验', model: 'once/1', analyze: async () => analysis('同一素材'),
    });
    assert.equal(notesF.run?.succeeded, 2, '同一素材的两个来源都能写成说明');
    assert.equal(hashedPaths.filter(file => file === managedPath).length, 1, '托管副本本轮只做一次 SHA-256');
  } finally {
    (fs as unknown as { createReadStream: typeof fs.createReadStream }).createReadStream = originalCreateReadStream;
  }

  // 300 条：跑得完、计数正确、并发不超过配置上限。
  const batchE = await seedBatch('三百条', 300);
  const manyActive = { current: 0, max: 0 };
  const many = { id: 'many-pool', name: '批量视觉', model: 'many/1', analyze: async () => {
    manyActive.current += 1; manyActive.max = Math.max(manyActive.max, manyActive.current);
    await new Promise(resolve => setTimeout(resolve, 10));
    manyActive.current -= 1;
    return analysis('批量画面');
  } };
  let notesE = readFormulaMaterialNotes(db, 'p', batchE.batchId);
  const started = Date.now();
  notesE = await organizeFormulaMaterialNotes(db, 'p', batchE.batchId, { expectedRevision: notesE.revision }, many);
  const elapsed = Date.now() - started;
  assert.equal(notesE.run?.state, 'completed');
  assert.equal(notesE.run?.succeeded, 300);
  assert.deepEqual(notesE.run?.progress.video, { total: 300, done: 300, failed: 0 });
  assert(manyActive.max >= 4 && manyActive.max <= ANALYSIS_CONCURRENCY_DEFAULT_MAX,
    `批量持续并发且不超过配置上限，实际 ${manyActive.max}`);
  assert(elapsed < 120_000, `300 条应在合理时间内跑完，实际 ${elapsed}ms`);
  console.log(`formula-analysis-pool: 自适应升降速、限流恢复、停止与 300 条通过（${elapsed}ms，峰值 ${manyActive.max} 路）`);
} finally {
  closeDb();
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
