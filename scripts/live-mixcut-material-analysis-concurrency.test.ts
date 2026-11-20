import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

// 使用与工作台相同的 SQLite 日志模式，视觉服务由本地夹具控制。
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-analysis-pool-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
const db = new Database(path.join(root, 'workbench.db'));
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
  const { readFormulaMaterialNotes, readFormulaMaterialProgress, organizeFormulaMaterialNotes, WorkGate } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const { listFormulaMaterialAnalyses } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { VIDEO_ACTION_ANALYSIS_METHOD: method } = await import('../lib/media-core/adapters/video-analysis.ts');
  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  assert.equal((await checkBatchProductionReadiness(options)).available, true);

  // 排队超时必须移除 waiter；授予后再 abort 也要按已取得处理并配对释放。
  const gate = new WorkGate(1);
  assert.equal(await gate.acquire(new AbortController().signal), true);
  const cancelled = new AbortController();
  const cancelledWait = gate.acquire(cancelled.signal);
  const granted = new AbortController();
  const grantedWait = gate.acquire(granted.signal);
  cancelled.abort();
  assert.equal(await cancelledWait, false);
  gate.release();
  granted.abort();
  assert.equal(await grantedWait, true, '已经授予的名额不因随后 abort 变成未授予');
  gate.release();
  assert.equal(await gate.acquire(new AbortController().signal), true, '取消的 waiter 不虚占后续名额');
  gate.release();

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

  // 最多 4 条在飞，且全部完成。
  const batchA = await seedBatch('并发八条', 8);
  const active = { current: 0, max: 0 };
  let releaseFirstWave!: () => void;
  const firstWave = new Promise<void>(resolve => { releaseFirstWave = resolve; });
  const releaseTimer = setTimeout(releaseFirstWave, 20_000).unref();
  const eight = { id: 'pool-vision', name: '并发视觉', model: 'pool/1', analyze: async () => {
    active.current += 1; active.max = Math.max(active.max, active.current);
    if (active.current === 4) releaseFirstWave();
    await firstWave;
    await new Promise(resolve => setTimeout(resolve, 200));
    active.current -= 1;
    return analysis('并发画面');
  } };
  let notes = readFormulaMaterialNotes(db, 'p', batchA.batchId);
  notes = await organizeFormulaMaterialNotes(db, 'p', batchA.batchId, { expectedRevision: notes.revision }, eight);
  clearTimeout(releaseTimer);
  assert.equal(active.max, 4, '画面分析最多 4 条在飞');
  assert.equal(notes.run?.state, 'completed');
  assert.deepEqual(notes.run?.progress.organize, { total: 8, done: 8, failed: 0 });
  assert.deepEqual(notes.run?.progress.video, { total: 8, done: 8, failed: 0 });
  assert.equal(notes.run?.succeeded, 8);
  const progress = readFormulaMaterialProgress(db, 'p', batchA.batchId);
  assert.equal(progress.run?.state, 'completed');
  assert.deepEqual(progress.run?.progress, notes.run?.progress, '轻量进度和完整列表的计数一致');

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
  assert.equal(listFormulaMaterialAnalyses(db, 'p').size, 11, '八条加其余三条都按内容存下了分析');
  let retryCalls = 0;
  notesB = await organizeFormulaMaterialNotes(db, 'p', batchB.batchId, { expectedRevision: notesB.revision }, {
    id: 'retry-pool', name: '补缺视觉', model: 'retry/1', analyze: async () => { retryCalls += 1; return analysis('补上缺口'); },
  });
  assert.equal(retryCalls, 1, '继续只补没完成的那一条');
  assert.equal(notesB.run?.state, 'completed');
  assert.equal(notesB.run?.succeeded, 4);

  // 429 退避后并发降到 1；之后恢复。
  const batchC = await seedBatch('限流六条', 6);
  const attempts = new Map<string, number>();
  const retryActive = { current: 0, max: 0 };
  const limited = { id: 'limited-pool', name: '限流视觉', model: 'limited/1', analyze: async (input: { assetId: string }) => {
    const attempt = (attempts.get(input.assetId) ?? 0) + 1;
    attempts.set(input.assetId, attempt);
    if (attempt > 1) { retryActive.current += 1; retryActive.max = Math.max(retryActive.max, retryActive.current); }
    try {
      await new Promise(resolve => setTimeout(resolve, 10));
      if (attempt === 1) throw new Error('HTTP 429 rate limit exceeded');
      return analysis('限流后成功');
    } finally { if (attempt > 1) retryActive.current -= 1; }
  } };
  let notesC = readFormulaMaterialNotes(db, 'p', batchC.batchId);
  notesC = await organizeFormulaMaterialNotes(db, 'p', batchC.batchId,
    { expectedRevision: notesC.revision, rateLimitDelaysMs: [10, 10, 10] }, limited);
  assert.equal(notesC.run?.state, 'completed', '429 退避后全部完成');
  assert.equal(notesC.run?.succeeded, 6);
  assert([...attempts.values()].every(value => value === 2), '每条只重试一次');
  assert.equal(retryActive.max, 1, '连续 429 后并发降到 1');

  // 60 秒后开始恢复：等待第一个恢复窗口，验证并发从 1 回到 2。
  const batchR = await seedBatch('限流恢复', 8);
  const attemptsR = new Map<string, number>();
  const recoveryActive = { current: 0, max: 0 };
  let notifyLimitedR!: () => void;
  let releaseRecoveryR!: () => void;
  const limitedR = new Promise<void>(resolve => { notifyLimitedR = resolve; });
  const recoveryReleaseR = new Promise<void>(resolve => { releaseRecoveryR = resolve; });
  let recoveredR = false;
  try {
    const modelR = { id: 'recovery-pool', name: '恢复视觉', model: 'recovery/1', analyze: async (input: { assetId: string }) => {
      const attempt = (attemptsR.get(input.assetId) ?? 0) + 1;
      attemptsR.set(input.assetId, attempt);
      if (input.assetId === batchR.assets[0].id && attempt === 1) {
        notifyLimitedR();
        throw new Error('HTTP 429 rate limit exceeded');
      }
      if (!recoveredR) { await recoveryReleaseR; return analysis('限流期间完成'); }
      recoveryActive.current += 1;
      recoveryActive.max = Math.max(recoveryActive.max, recoveryActive.current);
      try { await new Promise(resolve => setTimeout(resolve, 10)); }
      finally { recoveryActive.current -= 1; }
      return analysis('恢复后完成');
    } };
    let notesR = readFormulaMaterialNotes(db, 'p', batchR.batchId);
    const runningR = organizeFormulaMaterialNotes(db, 'p', batchR.batchId,
      { expectedRevision: notesR.revision, rateLimitDelaysMs: [10, 10, 10] }, modelR);
    await limitedR;
    // 恢复定时器每 10 秒检查一次；跨越首个 60 秒窗口即可，不把边界抖动锁死成某一路数。
    await new Promise(resolve => setTimeout(resolve, 70_500));
    recoveredR = true;
    releaseRecoveryR();
    notesR = await runningR;
    assert.equal(notesR.run?.state, 'completed');
    assert.equal(notesR.run?.succeeded, 8);
    assert(recoveryActive.max >= 2 && recoveryActive.max <= 4,
      '首个恢复窗口后工作池从 1 路逐步恢复，且始终不超过总并发 4');
  } finally {
    recoveredR = true;
    releaseRecoveryR();
  }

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

  // 300 条：跑得完、计数正确、最多 4 条在飞。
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
  assert(manyActive.max >= 2 && manyActive.max <= 4, '批量持续并发且最多 4 条在飞；核验耗时不必恰好重叠四条模型调用');
  assert(elapsed < 120_000, `300 条应在合理时间内跑完，实际 ${elapsed}ms`);
  console.log(`formula-analysis-pool: 4 路并发、失败隔离、429 降速、单条超时与 300 条通过（${elapsed}ms）`);
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
