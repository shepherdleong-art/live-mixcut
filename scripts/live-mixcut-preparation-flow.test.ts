// 工单 05：一次启动并行准备、按条接续分析、自动对照与断点恢复（后端编排层）。
// 全部使用隔离临时数据根、真实 SQLite/FFmpeg 合成短视频、固定假模型与可控 Promise 闸门；
// 不调用真实收费模型、不接触生产库或真实素材。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';
import Database from 'better-sqlite3';
import sharp from 'sharp';
import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import { fixtureStages, type StageCalls } from './luna-workflow-stage-fixture.ts';
import type { VideoContentAnalysis, VideoContentModel } from '../lib/media-core/adapters/video-analysis.ts';
import type { MaterialSellingPointEvidenceSet } from '../lib/live-mixcut/formula/material-selling-point-evidence.ts';

register('./typescript-extension-loader.mjs', import.meta.url);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-preparation-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
delete process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY;
delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;
delete process.env.FINAL_EDIT_ALIGNMENT_MODEL;

const US = 1_000_000;
const db = new Database(path.join(root, 'workbench.db'));
const timers: Array<NodeJS.Timeout> = [];

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitFor<T>(check: () => T | false | null | undefined, label: string, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`);
    await delay(25);
  }
}

async function waitPromise<T>(promise: Promise<T>, label: string, timeoutMs = 30_000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`等待超时：${label}`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 每个场景使用独立任务（卖点库/详情页是任务级），互不串状态。 */
let P = 'p1';

try {
  db.pragma('foreign_keys=ON');
  db.exec('CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL);');
  db.prepare('INSERT INTO projects VALUES (?,?)').run(P, '准备编排');
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, [P]);
  function beginProject(id: string): void {
    P = id;
    db.prepare('INSERT OR IGNORE INTO projects (id,name) VALUES (?,?)').run(P, '准备编排');
    seedLiveMixcutProjects(options, [P]);
  }

  const preparation = await import('../lib/live-mixcut/formula/preparation-run.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { createBatchProduction, createBatchProductionVersion } = await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy, listAssetSources, resolveSourceFilePath } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { readFormulaMaterialNotes } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const { saveFormulaMaterialAnalysis, saveFormulaMaterialSellingPointEvidence } =
    await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { VIDEO_BOUNDARY_ANALYSIS_METHOD } = await import('../lib/media-core/adapters/video-analysis.ts');
  const {
    normalizeSellingPointVisionEvidence, sellingPointVisionRequest, buildSellingPointVisionContext,
  } = await import('../lib/live-mixcut/formula/material-selling-point-evidence.ts');
  const {
    getPreviewProxyRow, isProxyReadable, setBatchPreviewMode,
  } = await import('../lib/live-mixcut/preview-proxy/store.ts');
  const {
    resetPreviewProxyQueueForTests, waitForPreviewProxyQueue, pendingPreviewProxyItems,
    setPreviewProxyQueueOptionsForTests,
  } = await import('../lib/live-mixcut/preview-proxy/queue.ts');
  const { importDetailPageImage, detailPageSourceFingerprint } = await import('../lib/live-mixcut/viral/detail-page.ts');
  const { readSellingPointsView } = await import('../lib/live-mixcut/viral/selling-points.ts');
  const { readViralSellingPointComparisonView } = await import('../lib/live-mixcut/viral/selling-point-comparison.ts');
  const { FORMULA_MATERIAL_FOLDER_METHOD } = await import('../lib/live-mixcut/formula/material-folders.ts');
  const detailPageJpg = await sharp({
    create: { width: 640, height: 960, channels: 3, background: '#f4efe6' },
  }).jpeg({ quality: 70 }).toBuffer();

  async function makeVideoFile(name: string, input: { size: string; seconds: number; color: string }): Promise<string> {
    const file = path.join(root, name);
    await runFfmpeg(['-f', 'lavfi', '-i', `color=${input.color}:s=${input.size}:r=25:d=${input.seconds}`,
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-y', file]);
    return file;
  }

  let serial = 0;
  function newBatch(label: string): string {
    serial += 1;
    return createBatchProduction(db, P, `${label}-${serial}`, undefined, { planningMode: 'formula' });
  }

  let colorSeed = 0x203040;
  function nextColor(): string {
    colorSeed = (colorSeed + 0x1d47) & 0xffffff;
    return `0x${colorSeed.toString(16).padStart(6, '0')}`;
  }

  interface Material { assetId: string; bindingId: string; code: string; sourcePath: string; logicalCode: string | null }
  async function addMaterial(batchId: string, code: string, input: { proxy: boolean; label?: string; seconds?: number }): Promise<Material> {
    const size = input.proxy ? '1440x810' : '320x180';
    const file = await makeVideoFile(`video-${serial}-${code}-${Math.random().toString(36).slice(2, 7)}.mp4`, {
      size, seconds: input.seconds ?? 5, color: nextColor(),
    });
    const assetId = await registerManagedCopy(db, P, { sourcePath: file });
    const sourcePath = `${code}_产品卖点展示_床头置物_全平台_单人出镜_${input.label ?? '合成'}_${serial}.mp4`;
    const binding = registerFormulaAssetBinding(db, P, batchId, { assetId, sourcePath });
    return { assetId, bindingId: binding.id, code, sourcePath, logicalCode: binding.logicalCode };
  }
  function sourcePathOf(assetId: string): string {
    const sources = listAssetSources(db, assetId);
    return path.resolve(resolveSourceFilePath(sources[0]!.locationJson));
  }
  /** 读取测试批次落盘的编排外壳（测试里项目/批次 id 均为安全字符）。 */
  interface PrepRecordLite { extraction?: { mode?: string; runId?: string | null } }
  function readPrepRecord(projectId: string, batchId: string): PrepRecordLite {
    const file = path.join(root, 'storage', 'live-mixcut', 'preparation-runs', projectId, `${batchId}.json`);
    return JSON.parse(fs.readFileSync(file, 'utf8')) as PrepRecordLite;
  }
  /** 把已有素材再绑定到另一个批次（多批共享同一原片/代理/内容分析）。 */
  function addBinding(batchId: string, source: Material, label = '共享'): Material {
    serial += 1;
    const sourcePath = `${source.code}_产品卖点展示_床头置物_全平台_单人出镜_${label}_${serial}.mp4`;
    const binding = registerFormulaAssetBinding(db, P, batchId, { assetId: source.assetId, sourcePath });
    return { assetId: source.assetId, bindingId: binding.id, code: source.code, sourcePath, logicalCode: binding.logicalCode };
  }
  async function addDetailPages(projectId: string, count = 1): Promise<void> {
    for (let i = 0; i < count; i += 1) {
      await importDetailPageImage(db, projectId, { sourceName: `详情${i + 1}.jpg`, bytes: detailPageJpg });
    }
  }
  /** 追加一张内容不同的详情页图片（详情页按内容去重，相同字节不会新增）。 */
  async function addVariantDetailPage(projectId: string, variant: string): Promise<void> {
    const bytes = await sharp({
      create: { width: 640, height: 960, channels: 3, background: variant === 'v2' ? '#dfe8d0' : '#e8d0df' },
    }).jpeg({ quality: 70 }).toBuffer();
    await importDetailPageImage(db, projectId, { sourceName: `详情-${variant}.jpg`, bytes });
  }

  // ---------- 固定假卖点提取模型（可加闸门/失败） ----------
  interface SellingModelState {
    extractCalls: number; recheckCalls: number; organizeCalls: number; summarizeCalls: number;
    extractStarted: () => void;
    extractGate: Promise<void>;
  }
  function makeSellingModel(overrides: Partial<{
    extractGate: Promise<void>; extractStarted: () => void;
    extractError: () => Error | null;
  }> = {}) {
    const state: SellingModelState = {
      extractCalls: 0, recheckCalls: 0, organizeCalls: 0, summarizeCalls: 0,
      extractStarted: overrides.extractStarted ?? (() => {}), extractGate: overrides.extractGate ?? Promise.resolve(),
    };
    const model = {
      id: 'fixture-sp', name: '固定卖点模型', model: 'sp/1',
      async extract() {
        state.extractCalls += 1;
        state.extractStarted();
        await state.extractGate;
        const error = overrides.extractError?.();
        if (error) throw error;
        return {
          productName: '测试床头', category: '家具', brand: '测试品牌',
          points: [{
            title: '床头置物', fact: '床头置物板可放绘本', evidenceQuote: '床头置物板可放绘本',
            tileRefs: ['tile_1'], limits: [], confidence: 'high',
          }],
        };
      },
      async recheck(input: { claim: string }) { state.recheckCalls += 1; return { quote: input.claim }; },
      async organize(input: { facts: Array<{ id: string; fact: string }> }) {
        state.organizeCalls += 1;
        return input.facts.map(fact => ({ title: '床头置物', detail: fact.fact, factIds: [fact.id] }));
      },
      async summarize(input: { groups: Array<{ id: string }> }) {
        state.summarizeCalls += 1;
        return {
          productSummary: '床头置物板可放绘本',
          themes: [{
            title: '床头置物', detail: '床头置物板可放绘本', kind: 'core' as const,
            groupIds: input.groups.map(group => group.id),
            visibleRequirements: [{ text: '手把绘本放到床头置物板', groupIds: input.groups.map(group => group.id) }],
          }],
        };
      },
    };
    return { model, state };
  }

  // ---------- 固定假画面模型（可加闸门/失败） ----------
  interface VisionModelState {
    analyzeCalls: number; inFlight: number; peak: number; analyzeAssetIds: string[];
    analyzeCounts: Record<string, number>;
    analyzeStarted: () => void; analyzeAssetStarted: (assetId: string) => void;
  }
  function makeVisionModel(overrides: Partial<{
    gate: (assetId: string, signal?: AbortSignal) => Promise<void>;
    analyzeError: (assetId: string) => Error | null;
  }> = {}) {
    const state: VisionModelState = {
      analyzeCalls: 0, inFlight: 0, peak: 0, analyzeAssetIds: [], analyzeCounts: {},
      analyzeStarted: () => {}, analyzeAssetStarted: () => {},
    };
    const model: VideoContentModel = {
      id: 'fixture-vision', name: '固定画面模型', model: 'vision/1',
      executionScope: 'fixture',
      imageCapacity: { maxImages: 50, maxEncodedBytes: 20 * 1024 * 1024 },
      async analyze(input: {
        assetId: string; filePath: string; signal?: AbortSignal;
        sellingPointVision?: { context: { requirements: Array<{ id: string }> } };
      }): Promise<VideoContentAnalysis> {
        state.analyzeCalls += 1;
        state.analyzeCounts[input.assetId] = (state.analyzeCounts[input.assetId] ?? 0) + 1;
        state.inFlight += 1;
        state.peak = Math.max(state.peak, state.inFlight);
        state.analyzeAssetIds.push(input.assetId);
        state.analyzeStarted();
        state.analyzeAssetStarted(input.assetId);
        try {
          await overrides.gate?.(input.assetId, input.signal);
          const error = overrides.analyzeError?.(input.assetId);
          if (error) throw error;
          let sellingPointEvidence: MaterialSellingPointEvidenceSet | undefined;
          if (input.sellingPointVision) {
            const request = input.sellingPointVision as unknown as Parameters<typeof normalizeSellingPointVisionEvidence>[1]['request'];
            const frames = Array.from({ length: 10 }, (_, index) => ({ index: index + 1, timeUs: index * 100_000 }));
            const evidence = normalizeSellingPointVisionEvidence(
              request.context.requirements.map(requirement => ({
                requirementId: requirement.id, status: 'supported', seen: true, evidenceFrames: [1, 2],
                subject: '产品', part: null, direction: null, observedAction: null, result: null,
                reason: '固定假模型核对', uncertainReasons: [],
              })), { request, frames });
            sellingPointEvidence = { version: 'material-selling-point-evidence-set/1', entries: [evidence] };
          }
          return {
            method: VIDEO_BOUNDARY_ANALYSIS_METHOD, durationUs: 5 * US,
            summary: '床头置物展示', sellingPoints: ['床头置物'], semanticTags: [],
            qualityIssues: [], coverFrameTimesUs: [0, 2 * US, 4 * US], usableRanges: [],
            scenes: [{ startUs: 0, endUs: 5 * US, description: '床头置物展示', labels: [], qualityScore: 0.9 }],
            folders: [], foldersMethod: FORMULA_MATERIAL_FOLDER_METHOD,
            speechObservation: { onCamera: 'no' as const, reason: '画面没有对镜说话' },
            ...(sellingPointEvidence ? { sellingPointEvidence } : {}),
          };
        } finally {
          state.inFlight -= 1;
        }
      },
    };
    return { model, state };
  }

  const visualPlan = {
    coarse: { startUs: 0, endUs: 4 * US }, head: { endpointUs: 0 }, tail: { endpointUs: 4 * US },
  };
  function lunaDep() {
    const calls: StageCalls = { prepare: 0, coarse: 0, head: 0, tail: 0 };
    const stages = fixtureStages(db, calls, new Map([['*', visualPlan]]));
    return { stages, calls };
  }

  function depsFor(parts: {
    selling?: ReturnType<typeof makeSellingModel>['model'];
    vision?: ReturnType<typeof makeVisionModel>['model'];
    luna?: ReturnType<typeof lunaDep>['stages'];
    readComparison?: typeof import('../lib/live-mixcut/viral/selling-point-comparison.ts')['readViralSellingPointComparisonView'];
  }): import('../lib/live-mixcut/formula/preparation-run.ts').FormulaPreparationDependencies {
    return {
      resolveSellingPointModel: async () => {
        if (!parts.selling) throw new Error('测试未提供卖点模型');
        return parts.selling;
      },
      resolveVisionModel: async () => {
        if (!parts.vision) throw new Error('测试未提供画面模型');
        return parts.vision;
      },
      resolveLunaStages: async () => parts.luna ?? lunaDep().stages,
      ...(parts.readComparison ? { readComparison: parts.readComparison } : {}),
    };
  }

  // ---------- 预置卖点库（模拟已就绪/已归纳版本） ----------
  let libraryRevision = 0;
  function makeReadyLibrary(input: {
    factText?: string; factTitle?: string; requirementText?: string; infoOnly?: boolean;
  } = {}): { libraryId: string; revision: number; summary: Record<string, unknown> } {
    const maxRevision = (db.prepare('SELECT max(revision) AS value FROM live_mixcut_viral_selling_point_libraries WHERE projectId=?')
      .get(P) as { value: number | null }).value ?? 0;
    libraryRevision = Math.max(libraryRevision + 1, maxRevision + 1);
    const revision = libraryRevision;
    const libraryId = `lib-prep-${revision}`;
    const now = new Date().toISOString();
    const fact = input.factText ?? '床头置物板可放绘本';
    const themeId = `theme-bed-${revision}`;
    const reqId = `req-put-${revision}`;
    const summary = {
      version: 'viral-selling-point-summary/1',
      productSummary: fact, generatedAt: now,
      model: { id: 'fixture-sp', name: '固定卖点模型', model: 'sp/1' },
      themes: [{
        id: themeId, ordinal: 0, title: input.factTitle ?? '床头置物', detail: fact, kind: 'core',
        factIds: [`fact-${revision}`],
        visibleRequirements: input.infoOnly ? [] : [{
          id: reqId, text: input.requirementText ?? '手把绘本放到床头置物板', factIds: [`fact-${revision}`],
        }],
      }],
    };
    if (input.infoOnly) summary.themes[0]!.kind = 'info_only' as never;
    const report = {
      sourceFingerprint: detailPageSourceFingerprint(db, P),
      pages: [{ pageIndex: 0, filename: '详情.jpg', width: 600, height: 900, tileCount: 1,
        productName: '测试床头', category: '家具', brand: '测试品牌' }],
      pointMeta: { [`fact-${revision}`]: { pageIndexes: [0], evidenceRefs: [{ pageIndex: 0, tileRef: 'tile_1' }],
        riskLevel: 'low', evidenceGate: 'passed' } },
      summary,
    };
    db.prepare(`INSERT INTO live_mixcut_viral_selling_point_libraries
      (id,projectId,revision,sourceFingerprint,modelJson,status,reportJson,createdAt)
      VALUES (?,?,?,?,?,?,?,?)`).run(libraryId, P, revision, 'fixture-detail',
      JSON.stringify({ id: 'fixture-sp', name: '固定卖点模型', model: 'sp/1' }), 'ready', JSON.stringify(report), now);
    db.prepare(`INSERT INTO live_mixcut_viral_selling_points
      (id,libraryId,ordinal,title,factText,detail,evidence,limitsJson,checked,createdAt)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(`fact-${revision}`, libraryId, 0, input.factTitle ?? '床头置物',
      fact, fact, `详情页原文：${fact}`, '[]', 1, now);
    return { libraryId, revision, summary };
  }
  function addReadyLibraryForTest(input: Parameters<typeof makeReadyLibrary>[0] = {}) {
    return makeReadyLibrary(input);
  }

  // 预置某素材当前卖点库版本的定向画面证据（模拟“分析已完成”）
  function seedCurrentAnalysis(batchId: string, material: Material, libraryId: string, summary: Record<string, unknown>,
    visionModel: { id: string; model: string; executionScope?: string; imageCapacity?: { maxImages: number; maxEncodedBytes: number } }) {
    const context = buildSellingPointVisionContext({
      libraryId, libraryRevision: Number((db.prepare('SELECT revision FROM live_mixcut_viral_selling_point_libraries WHERE id=?').get(libraryId) as { revision: number }).revision),
      summary: summary as never,
    });
    const request = sellingPointVisionRequest(context, visionModel as never);
    const frames = Array.from({ length: 10 }, (_, index) => ({ index: index + 1, timeUs: index * 100_000 }));
    const evidence = normalizeSellingPointVisionEvidence(
      context.requirements.map(requirement => ({
        requirementId: requirement.id, status: 'supported', seen: true, evidenceFrames: [1],
        subject: '产品', part: null, direction: null, observedAction: null, result: null,
        reason: '预置固定证据', uncertainReasons: [],
      })), { request, frames });
    const binding = db.prepare('SELECT contentFingerprint FROM live_mixcut_formula_asset_bindings WHERE id=?')
      .get(material.bindingId) as { contentFingerprint: string };
    const analysis = {
      method: VIDEO_BOUNDARY_ANALYSIS_METHOD, durationUs: 5 * US,
      summary: '预置画面观察', sellingPoints: [], semanticTags: [], qualityIssues: [],
      coverFrameTimesUs: [0, 2 * US, 4 * US], usableRanges: [],
      scenes: [{ startUs: 0, endUs: 5 * US, description: '预置画面观察', labels: [], qualityScore: 0.9 }],
      folders: [], foldersMethod: FORMULA_MATERIAL_FOLDER_METHOD,
      speechObservation: { onCamera: 'no' as const, reason: '画面没有对镜说话' },
      sellingPointEvidence: { version: 'material-selling-point-evidence-set/1', entries: [evidence] },
    };
    const saved = saveFormulaMaterialAnalysis(db, P, {
      contentFingerprint: binding.contentFingerprint, analysis: analysis as never,
      provider: { id: 'fixture-vision', name: '固定画面模型', model: 'vision/1' },
    });
    saveFormulaMaterialSellingPointEvidence(db, P, {
      contentFingerprint: binding.contentFingerprint,
      set: { version: 'material-selling-point-evidence-set/1', entries: [evidence] } as never,
    });
    return saved;
  }

  // 可控代理编码闸门：包裹真实 runFfmpeg，只在测试放行后完成；记录并发与开始顺序。
  interface ProxyHarness {
    gates: Map<string, { started: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> }>;
    startedOrder: string[];
    active: Set<string>; peak: number;
    failOnce: Set<string>;
    addGate(assetId: string): { started: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> };
    failNext(assetId: string): void;
    install(): void;
    reset(): void;
  }
  function proxyHarness(): ProxyHarness {
    const harness: ProxyHarness = {
      gates: new Map(), startedOrder: [], active: new Set(), peak: 0, failOnce: new Set(),
      addGate(assetId) {
        const gate = { started: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
        harness.gates.set(assetId, gate);
        return gate;
      },
      failNext(assetId) { harness.failOnce.add(assetId); },
      install() {
        resetPreviewProxyQueueForTests(db);
        setPreviewProxyQueueOptionsForTests(db, {
          encode: async (args: string[], encodeOptions: Parameters<typeof runFfmpeg>[1]) => {
            if (args.includes('lavfi')) return runFfmpeg(args, encodeOptions);
            const sourcePath = args.includes('-i') ? args[args.indexOf('-i') + 1] : '';
            let assetId: string | undefined;
            if (sourcePath) {
              for (const [knownPath, knownId] of pathToAsset) {
                if (knownPath.toLowerCase() === path.resolve(sourcePath).toLowerCase()) { assetId = knownId; break; }
              }
            }
            const gate = assetId ? harness.gates.get(assetId) : undefined;
            const shouldFail = assetId ? harness.failOnce.delete(assetId) : false;
            if (assetId && gate) {
              harness.startedOrder.push(assetId);
              harness.active.add(assetId);
              harness.peak = Math.max(harness.peak, harness.active.size);
              gate.started.resolve();
              try {
                await gate.release.promise;
              } finally {
                harness.active.delete(assetId);
              }
            }
            if (shouldFail) throw new Error('fixture proxy encode failed');
            return runFfmpeg(args, encodeOptions);
          },
        });
      },
      reset() { resetPreviewProxyQueueForTests(db); },
    };
    return harness;
  }
  const pathToAsset = new Map<string, string>();
  function rememberSource(material: Material): void {
    pathToAsset.set(sourcePathOf(material.assetId), material.assetId);
  }

  // ===========================================================================
  // 1. 一次启动并行：提取与已开启代理同时开始；代理全局 1、分析独立并发、按条接续
  // ===========================================================================
  async function testStartParallelAndPerItemContinuation() {
    resetPreviewProxyQueueForTests(db);
    await addDetailPages(P, 1);
    const batchId = newBatch('并行接续');
    setBatchPreviewMode(db, P, batchId, 'enabled');
    const a = await addMaterial(batchId, 'P1', { proxy: true });
    const b = await addMaterial(batchId, 'P2', { proxy: true });
    rememberSource(a); rememberSource(b);
    const proxy = proxyHarness();
    const gateA = proxy.addGate(a.assetId);
    const gateB = proxy.addGate(b.assetId);
    proxy.install();

    const extractGate = Promise.withResolvers<void>();
    const extractStarted = Promise.withResolvers<void>();
    const selling = makeSellingModel({ extractGate: extractGate.promise, extractStarted: () => extractStarted.resolve() });
    const analyzeGateA = Promise.withResolvers<void>();
    const analyzeGateB = Promise.withResolvers<void>();
    const analyzeStartedA = Promise.withResolvers<void>();
    const analyzeStartedB = Promise.withResolvers<void>();
    const vision = makeVisionModel({
      gate: async assetId => {
        if (assetId === a.assetId) { analyzeStartedA.resolve(); await analyzeGateA.promise; }
        if (assetId === b.assetId) { analyzeStartedB.resolve(); await analyzeGateB.promise; }
      },
    });
    const deps = depsFor({ selling: selling.model, vision: vision.model });
    const startedAt = Date.now();
    const view0 = await preparation.startFormulaPreparation(db, P, batchId, { providerId: 'fixture' }, deps);
    assert.ok(Date.now() - startedAt < 5_000, '启动接口应快速返回，不等整批完成');
    assert.ok(view0.run?.runId, '返回不透明 runId');
    assert.equal(view0.run.stageIntents.proxies, 'enabled');
    assert.equal(view0.run.canGenerateTopics, false, '尚未就绪不能生成选题');
    await Promise.all([
      waitPromise(extractStarted.promise, '提取开始'),
      waitPromise(gateA.started.promise, '代理 A 开始编码'),
    ]);
    assert.equal(selling.state.extractCalls, 1, '提取与代理在同一次启动并行开始');
    assert.equal(vision.state.analyzeCalls, 0, '卖点库未就绪不抢跑画面分析');
    assert.equal(proxy.active.size, 1, '代理全局最多 1 条在途');
    assert.ok(pendingPreviewProxyItems(db).some(item => item.assetId === b.assetId), '代理 B 排队等待，不并发编码');

    // 重复 start 不应重复排队/重复提取
    const duplicate = await preparation.startFormulaPreparation(db, P, batchId, { providerId: 'fixture' }, deps);
    assert.equal(duplicate.run?.runId, view0.run?.runId, '重复点击返回同一活动运行');
    assert.equal(selling.state.extractCalls, 1, '重复点击不重复调用提取模型');
    assert.equal(pendingPreviewProxyItems(db).filter(item => item.assetId === b.assetId).length, 1, '代理只排一次');

    extractGate.resolve();
    await waitFor(() => readSellingPointsView(db, P).library?.summary, '卖点库就绪', 20_000);
    await waitFor(() => preparation.readFormulaPreparationView(db, P, batchId).run?.stages.extraction.state === 'completed', '提取阶段完成', 20_000);
    // 代理 A 仍被闸门拦住：进度视图应标出当前代理与下一条。
    const waitingView = preparation.readFormulaPreparationView(db, P, batchId);
    assert.equal(waitingView.run?.stages.proxies.current?.assetId, a.assetId, '当前代理是 A');
    assert.equal(waitingView.run?.stages.proxies.next?.assetId, b.assetId, '下一条代理是 B');
    assert.equal(waitingView.run?.stages.extraction.state, 'completed', '提取完成');
    assert.equal(waitingView.run?.stages.analysis.state, 'waiting', '素材仍等代理，不标完成');
    assert.equal(vision.state.analyzeCalls, 0, '无可用代理不发起画面分析');

    // 放行 A：第一条具备条件即发起分析，不等 B 代理完成。
    gateA.release.resolve();
    await waitPromise(analyzeStartedA.promise, 'A 开始分析', 20_000);
    await waitPromise(gateB.started.promise, '代理 B 在 A 分析时继续生成', 20_000);
    assert.equal(proxy.active.size, 1, '代理队列保持全局 1');
    assert.equal(proxy.peak, 1, '代理并发峰值必须为 1');
    assert.equal(vision.state.analyzeAssetIds.includes(b.assetId), false, 'B 代理未就绪时尚未分析 B');
    assert(!vision.state.analyzeAssetIds.includes(b.assetId), 'B 等自己的代理');
    assert(vision.state.analyzeAssetIds.includes(a.assetId), 'A 已按条接续分析');

    // B 代理完成 → 唤醒 B 的分析；A 仍在分析（可控闸门）时 B 也能启动 → 分析并发与代理并发独立。
    gateB.release.resolve();
    await waitPromise(analyzeStartedB.promise, 'B 开始分析', 20_000);
    assert.equal(vision.state.peak, 2, '分析并发独立于代理并发（A、B 同时在途；代理仍为 1）');
    assert.equal(proxy.peak, 1, '代理并发始终为 1');
    analyzeGateA.resolve();
    analyzeGateB.resolve();
    const done = await waitFor(() => {
      const view = preparation.readFormulaPreparationView(db, P, batchId);
      return view.run?.state === 'completed' ? view : false;
    }, '准备完成');
    assert.equal(done.run?.stages.analysis.state, 'completed');
    assert.equal(done.run?.stages.analysis.counts.total, 2);
    assert.equal(done.run?.stages.analysis.counts.done, 2);
    assert.equal(done.run?.stages.analysis.counts.failed, 0);
    assert.equal(done.run?.stages.analysis.counts.pending, 0);
    assert.equal(done.run?.stages.comparison.state, 'completed', '分析完成自动对照一次');
    assert.equal(done.run?.stages.comparison.comparisonStatus, 'complete');
    assert.equal(done.run?.canGenerateTopics, true, '对照就绪后开放生成选题建议');
    assert.equal(done.canGenerateTopics, true);
    assert.equal(selling.state.summarizeCalls, 1);
    await waitForPreviewProxyQueue(db);
    console.log('  ✓ 1 启动并行：提取+已开启代理同时开始、代理全局1、分析独立并发、按条接续');
  }

  // ===========================================================================
  // 2. 重复点击/刷新/GET/双窗口幂等：只自动对照一次，不触发写稿或重复付费调用
  // ===========================================================================
  async function testIdempotentAutoCompareAndReuse() {
    beginProject('p2');
    resetPreviewProxyQueueForTests(db);
    const batchId = newBatch('自动对照幂等');
    await addMaterial(batchId, 'P1', { proxy: false });
    await addDetailPages(P, 1);
    const extractGate = Promise.withResolvers<void>();
    const extractStarted = Promise.withResolvers<void>();
    const selling = makeSellingModel({ extractGate: extractGate.promise, extractStarted: () => extractStarted.resolve() });
    const vision = makeVisionModel();
    const luna = lunaDep();
    const deps = depsFor({ selling: selling.model, vision: vision.model, luna: luna.stages });
    const started = await preparation.startFormulaPreparation(db, P, batchId, { providerId: 'fixture' }, deps);
    await waitPromise(extractStarted.promise, '提取开始');
    extractGate.resolve();
    const done = await waitFor(() => {
      const view = preparation.readFormulaPreparationView(db, P, batchId);
      return view.run?.state === 'completed' ? view : false;
    }, '首次准备完成', 30_000);
    assert.equal(done.run?.stages.extraction.state, 'completed');
    assert.equal(done.run?.stages.analysis.state, 'completed');
    assert.equal(done.run?.stages.comparison.state, 'completed');
    assert.equal(done.run?.attempts.comparison, 1, '同一版本只自动对照一次');
    const completedAt = done.run?.stages.comparison.completedAt;
    const comparisonFingerprint = done.run?.stages.comparison.comparisonFingerprint;
    assert.ok(completedAt && comparisonFingerprint);
    assert.equal(vision.state.analyzeCalls, 1, '直接可放原片只分析一次');
    assert.equal(selling.state.extractCalls, 1);

    // 刷新/轮询 GET：不改变完成回执、不产生模型调用、不写稿。
    for (let i = 0; i < 3; i += 1) {
      const refreshed = preparation.readFormulaPreparationView(db, P, batchId);
      assert.equal(refreshed.run?.state, 'completed');
      assert.equal(refreshed.run?.stages.comparison.completedAt, completedAt, '刷新不重复对照');
      assert.equal(refreshed.run?.stages.comparison.state, 'completed');
      assert.equal(refreshed.canGenerateTopics, true);
    }
    assert.equal(vision.state.analyzeCalls, 1);
    assert.equal(selling.state.extractCalls, 1);

    // 双窗口重复 start（完成态再次开始）→ 新运行复用已有卖点库与分析结果，不重复付费调用；对照复用回执不重复计次。
    const second = await preparation.startFormulaPreparation(db, P, batchId, { providerId: 'fixture' }, deps);
    assert.notEqual(second.run?.runId, started.run?.runId, '完成后的再次开始建立新运行身份');
    const secondDone = await waitFor(() => {
      const view = preparation.readFormulaPreparationView(db, P, batchId);
      return view.run?.state === 'completed' ? view : false;
    }, '复用运行完成', 30_000);
    assert.equal(selling.state.extractCalls, 1, '已有卖点库复用，不重新提取');
    assert.equal(vision.state.analyzeCalls, 1, '已有画面分析复用，不重复调用模型');
    assert.equal(secondDone.run?.stages.extraction.state, 'reused');
    assert.equal(secondDone.run?.stages.analysis.state, 'reused');
    assert.equal(secondDone.run?.stages.analysis.counts.total, 1);
    assert.equal(secondDone.run?.stages.analysis.counts.reused, 1);
    assert.equal(secondDone.run?.stages.comparison.state, 'reused', '同一指纹只自动对照一次，复用完成回执');
    assert.equal(secondDone.run?.stages.comparison.completedAt, completedAt);
    assert.equal(secondDone.run?.stages.comparison.comparisonFingerprint, comparisonFingerprint);
    assert.equal(secondDone.run?.attempts.comparison, 0, '复用回执不增加自动对照尝试');
    assert.equal(secondDone.run?.canGenerateTopics, true);
    assert.match(secondDone.run?.message ?? '', /选题|完成/);
    // 不自动写稿/生成人群：库/脚本表不变（无任何写稿运行/审计行）。
    const writeRuns = db.prepare("SELECT count(*) AS count FROM sqlite_master WHERE type='table' AND name='live_mixcut_viral_write_runs'").get() as { count: number };
    if (writeRuns.count) {
      assert.equal((db.prepare('SELECT count(*) AS count FROM live_mixcut_viral_write_runs').get() as { count: number }).count, 0,
        '准备完成不得自动写稿或生成人群选题');
    }
    console.log('  ✓ 2 重复点击/刷新/GET/新运行：同版本只自动对照一次、已就绪全部复用、不自动写稿');
  }

  // ===========================================================================
  // 3. 跳过批量代理/部分缺代理：只用直放或已有代理，缺失给原因与开启/单条生成入口；单条生成后接续
  // ===========================================================================
  async function testSkippedBatchProxyAndPartialMissing() {
    beginProject('p3');
    resetPreviewProxyQueueForTests(db);
    await addDetailPages(P, 1);
    const batchId = newBatch('跳过批量代理');
    const a = await addMaterial(batchId, 'P1', { proxy: true });
    const b = await addMaterial(batchId, 'P2', { proxy: true });
    const direct = await addMaterial(batchId, 'P3', { proxy: false });
    rememberSource(a); rememberSource(b); rememberSource(direct);
    db.prepare(`INSERT INTO live_mixcut_batch_preview_proxy_settings (batchId,projectId,mode,decidedAt,updatedAt)
      VALUES (?,?,?,?,?)`).run(batchId, P, 'skipped', new Date().toISOString(), new Date().toISOString());
    // 卖点库：复用已就绪的版本（避免提取）；需求为通用展示，直接素材可先分析。
    addReadyLibraryForTest();
    const selling = makeSellingModel();
    const analyzeGate = Promise.withResolvers<void>();
    const directStarted = Promise.withResolvers<void>();
    const vision = makeVisionModel({ gate: async assetId => {
      if (assetId === direct.assetId) { directStarted.resolve(); await analyzeGate.promise; }
    } });
    const deps = depsFor({ selling: selling.model, vision: vision.model });
    const started = await preparation.startFormulaPreparation(db, P, batchId, { providerId: 'fixture' }, deps);
    await waitPromise(directStarted.promise, '直放素材 P3 先分析', 20_000);
    analyzeGate.resolve();
    const waiting = await waitFor(() => {
      const view = preparation.readFormulaPreparationView(db, P, batchId);
      return view.run?.stages.proxies.state === 'skipped' && view.run.stages.analysis.items.some(item => item.assetId === a.assetId && item.state === 'waiting_proxy')
        ? view : false;
    }, '跳过批量代理并标出缺失代理', 20_000);
    assert.equal(selling.state.extractCalls, 0, '已有卖点库不重提');
    assert.equal((db.prepare('SELECT mode FROM live_mixcut_batch_preview_proxy_settings WHERE batchId=?').get(batchId) as { mode: string }).mode, 'skipped',
      '不擅自把批次代理开关改为开启');
    assert.equal(getPreviewProxyRow(db, P, a.assetId), null, '跳过批量代理不生成 A/B 的代理');
    assert.equal(getPreviewProxyRow(db, P, b.assetId), null);
    const proxyStage = waiting.run!.stages.proxies;
    assert.equal(proxyStage.batchProxySkipped, true);
    assert.equal(proxyStage.counts.pending, 2);
    const itemA = waiting.run!.stages.analysis.items.find(item => item.assetId === a.assetId)!;
    assert.equal(itemA.state, 'waiting_proxy');
    assert.match(itemA.reasons.join('；'), /跳过|缺少.*代理|未开启/);
    assert(itemA.recovery.some(action => action.kind === 'enable_proxy' || action.body?.action === 'set-mode'), '缺失代理给开启批量代理入口');
    assert(itemA.recovery.some(action => action.kind === 'generate_proxy' || action.body?.assetId === a.assetId), '缺失代理给单条生成入口');
    assert.equal(waiting.run?.stages.comparison.state, 'pending', '部分素材缺代理/未分析时保持待对照');
    assert.equal(waiting.run?.canGenerateTopics, false);
    assert.equal(vision.state.analyzeAssetIds.includes(a.assetId), false, '缺代理不擅自全分辨率分析');

    analyzeGate.resolve();
    // 通过准备接口显式单条生成 A 的代理（不开启批量代理）
    const retried = await preparation.retryFormulaPreparation(db, P, batchId,
      { runId: started.run!.runId, stage: 'proxy', assetId: a.assetId }, deps);
    assert.equal(retried.run?.stages.proxies.mode, 'skipped');
    await waitFor(() => isProxyReadable(getPreviewProxyRow(db, P, a.assetId)), '单条代理 A 生成完成', 30_000);
    const afterA = await waitFor(() => {
      const view = preparation.readFormulaPreparationView(db, P, batchId);
      return view.run?.stages.analysis.items.find(item => item.assetId === a.assetId)?.state === 'done' ? view : false;
    }, 'A 代理就绪后自动接续分析', 30_000);
    assert.equal(afterA.run?.stages.analysis.items.find(item => item.assetId === b.assetId)?.state, 'waiting_proxy', 'B 仍缺代理');
    assert.equal(afterA.run?.stages.analysis.counts.done, 2, 'P3 与 A 完成，B 待处理');
    assert.equal(afterA.run?.stages.analysis.counts.pending, 1);
    assert.equal(afterA.run?.stages.comparison.state, 'pending');
    assert.equal(afterA.run?.canGenerateTopics, false);
    // 停止清理（B 仍待处理）
    preparation.stopFormulaPreparation(db, P, batchId, { runId: started.run!.runId });
    console.log('  ✓ 3 跳过批量代理：缺代理给原因/入口、不擅自开启、单条生成后自动按条接续');
  }

  // ===========================================================================
  // 4. 代理优先只下一条；代理先好/提取后好的顺序；分析独立并发；自动对照一次
  // ===========================================================================
  async function testProxyPriorityAndProxyFirstOrder() {
    beginProject('p4');
    resetPreviewProxyQueueForTests(db);
    await addDetailPages(P, 1);
    const batchId = newBatch('代理优先先好');
    setBatchPreviewMode(db, P, batchId, 'enabled');
    const a = await addMaterial(batchId, 'P1', { proxy: true });
    const b = await addMaterial(batchId, 'P2', { proxy: true });
    const c = await addMaterial(batchId, 'P3', { proxy: true });
    rememberSource(a); rememberSource(b); rememberSource(c);
    const proxy = proxyHarness();
    const gateA = proxy.addGate(a.assetId);
    const gateB = proxy.addGate(b.assetId);
    const gateC = proxy.addGate(c.assetId);
    proxy.install();
    const extractGate = Promise.withResolvers<void>();
    const extractStarted = Promise.withResolvers<void>();
    const selling = makeSellingModel({ extractGate: extractGate.promise, extractStarted: () => extractStarted.resolve() });
    const analyzeStarted = new Map<string, PromiseWithResolvers<void>>();
    for (const material of [a, b, c]) analyzeStarted.set(material.assetId, Promise.withResolvers<void>());
    const analyzeGate = Promise.withResolvers<void>();
    const vision = makeVisionModel({ gate: async assetId => {
      const started = analyzeStarted.get(assetId);
      if (!started) return;
      started.resolve();
      await analyzeGate.promise;
    } });
    const deps = depsFor({ selling: selling.model, vision: vision.model });
    const started = await preparation.startFormulaPreparation(db, P, batchId, { providerId: 'fixture' }, deps);
    await Promise.all([
      waitPromise(extractStarted.promise, '提取开始(代理优先)'),
      waitPromise(gateA.started.promise, '代理 A 开始'),
    ]);
    assert.equal(proxy.active.size, 1);
    assert.equal(proxy.startedOrder.includes(c.assetId), false);
    const before = preparation.readFormulaPreparationView(db, P, batchId);
    assert.equal(before.run?.stages.proxies.current?.assetId, a.assetId, '当前代理 A');
    assert.equal(before.run?.stages.proxies.next?.assetId, b.assetId, '默认下一条 B');
    assert.equal(before.run?.stages.proxies.queue.order[0], b.assetId);
    const prioritized = preparation.prioritizeFormulaPreparationProxy(db, P, batchId, {
      runId: started.run!.runId, assetId: c.assetId,
    });
    assert.equal(prioritized.run?.stages.proxies.current?.assetId, a.assetId, '优先只改下一条，不打断当前 A');
    assert.equal(prioritized.run?.stages.proxies.next?.assetId, c.assetId, '下一条变为 C');
    assert.deepEqual(prioritized.run?.stages.proxies.queue.order.slice(0, 2), [c.assetId, b.assetId]);
    gateA.release.resolve();
    await waitPromise(gateC.started.promise, '优先的 C 第二个开始');
    assert.equal(proxy.startedOrder[1], c.assetId, 'C 先于 B 开始');
    assert.equal(proxy.startedOrder.includes(b.assetId), false, 'B 仍排队');
    assert.equal(proxy.peak, 1, '代理全局并发始终 1');
    gateC.release.resolve();
    await waitPromise(gateB.started.promise, 'B 最后开始');
    gateB.release.resolve();
    await waitFor(() => {
      const view = preparation.readFormulaPreparationView(db, P, batchId);
      return view.run?.stages.proxies.state === 'completed' ? view : false;
    }, '三条代理先于提取全部就绪', 30_000);
    assert.equal(selling.state.extractCalls, 1, '提取仍在等，只调用一次');
    assert.equal(vision.state.analyzeCalls, 0, '卖点库未就绪不调用画面模型');
    const waitingView = preparation.readFormulaPreparationView(db, P, batchId);
    assert.equal(waitingView.run?.stages.extraction.state, 'running');
    assert.equal(waitingView.run?.stages.analysis.state, 'waiting', '代理先好也等卖点库，不提前分析');
    extractGate.resolve();
    await Promise.all([...analyzeStarted.entries()].map(([assetId, started]) =>
      waitPromise(started.promise, `代理先好后分析开始 ${assetId}`, 30_000)));
    assert.equal(vision.state.analyzeCalls, 3, '三条各分析一次');
    assert.equal(new Set(vision.state.analyzeAssetIds).size, 3);
    assert(vision.state.peak >= 2, '画面分析并发不被代理全局 1 串行化');
    analyzeGate.resolve();
    const done = await waitFor(() => {
      const view = preparation.readFormulaPreparationView(db, P, batchId);
      return view.run?.state === 'completed' ? view : false;
    }, '代理先好后完成', 40_000);
    assert.equal(vision.state.analyzeCalls, 3, '三条各只分析一次');
    assert.equal(done.run?.stages.comparison.state, 'completed');
    assert.equal(done.run?.attempts.comparison, 1, '同一版本只自动对照一次');
    assert.equal(done.run?.canGenerateTopics, true);
    assert.equal(done.run?.stages.analysis.counts.total, 3);
    assert.equal(done.run?.stages.analysis.counts.done, 3);
    console.log('  ✓ 4 代理优先/代理先好：只下一条不打断当前、全局 1、提取后按条接续、分析独立并发、对照一次');
  }

  // ===========================================================================
  // 5. 停止当前批不取消其他批共享的提取/代理（在飞与排队）；另一批继续完成
  // ===========================================================================
  async function testStopKeepsSharedProxyAndExtraction() {
    beginProject('p5');
    resetPreviewProxyQueueForTests(db);
    await addDetailPages(P, 1);
    const batch1 = newBatch('共享-批1');
    const batch2 = newBatch('共享-批2');
    setBatchPreviewMode(db, P, batch1, 'enabled');
    setBatchPreviewMode(db, P, batch2, 'enabled');
    const m1 = await addMaterial(batch1, 'S1', { proxy: true });
    const m2 = await addMaterial(batch1, 'S2', { proxy: true });
    rememberSource(m1); rememberSource(m2);
    const s1 = addBinding(batch2, m1);
    const s2 = addBinding(batch2, m2);
    assert.equal(s1.assetId, m1.assetId);
    assert.equal(s2.assetId, m2.assetId);
    const proxy = proxyHarness();
    const gate1 = proxy.addGate(m1.assetId);
    const gate2 = proxy.addGate(m2.assetId);
    proxy.install();
    const extractGate = Promise.withResolvers<void>();
    const extractStarted = Promise.withResolvers<void>();
    const selling = makeSellingModel({ extractGate: extractGate.promise, extractStarted: () => extractStarted.resolve() });
    const vision = makeVisionModel();
    const deps = depsFor({ selling: selling.model, vision: vision.model });
    const run1 = await preparation.startFormulaPreparation(db, P, batch1, { providerId: 'fixture' }, deps);
    await waitPromise(extractStarted.promise, '共享提取开始');
    await waitPromise(gate1.started.promise, '共享代理 S1 开始');
    const run2 = await preparation.startFormulaPreparation(db, P, batch2, { providerId: 'fixture' }, deps);
    assert.notEqual(run1.run!.runId, run2.run!.runId);
    await waitFor(() => {
      const record = readPrepRecord(P, batch2);
      return record.extraction?.mode === 'run' && record.extraction?.runId ? record : false;
    }, '批2已登记共享提取与代理请求');
    assert.equal(selling.state.extractCalls, 1, '两批共享同一次提取调用');
    assert.equal(pendingPreviewProxyItems(db).filter(item => item.assetId === m2.assetId).length, 1, 'S2 只排一次');
    const stopped = preparation.stopFormulaPreparation(db, P, batch1, { runId: run1.run!.runId });
    assert.equal(stopped.run?.state, 'stopped');
    assert.ok(stopped.run?.stopRequestedAt);
    assert.equal(selling.state.extractCalls, 1);
    assert.equal(readSellingPointsView(db, P).run?.state, 'running', '停止批1不取消其他批共享的提取');
    assert.equal(pendingPreviewProxyItems(db).some(item => item.assetId === m2.assetId), true,
      '批2仍需要的排队代理 S2 不被取消');
    assert.equal(isProxyReadable(getPreviewProxyRow(db, P, m1.assetId)), false, '在飞代理 S1 未被取消/未提前完成');
    extractGate.resolve();
    gate1.release.resolve();
    await waitPromise(gate2.started.promise, 'S2 在 S1 后开始');
    assert.equal(proxy.startedOrder[0], m1.assetId);
    gate2.release.resolve();
    const done = await waitFor(() => {
      const view = preparation.readFormulaPreparationView(db, P, batch2);
      return view.run?.state === 'completed' ? view : false;
    }, '批2继续并完成', 45_000);
    assert.equal(selling.state.extractCalls, 1, '提取未被取消也不重做');
    assert.equal(vision.state.analyzeCalls, 2, '批2的两条素材各分析一次');
    assert.equal(new Set(vision.state.analyzeAssetIds).size, 2);
    assert.equal(done.run?.stages.comparison.state, 'completed');
    assert.equal(done.run?.canGenerateTopics, true);
    const view1 = preparation.readFormulaPreparationView(db, P, batch1);
    assert.equal(view1.run?.state, 'stopped', '批1保持停止不自动推进');
    assert.equal(view1.run?.canGenerateTopics, false);
    await waitForPreviewProxyQueue(db);
    console.log('  ✓ 5 停止批1不取消共享提取/在飞代理/排队代理；批2继续完成');
  }

  // ===========================================================================
  // 6. 提取失败、分析部分失败：各自只重试对应范围；成功项不重做
  // ===========================================================================
  async function testStageFailuresAndScopedRetry() {
    beginProject('p6');
    resetPreviewProxyQueueForTests(db);
    await addDetailPages(P, 1);
    const batchId = newBatch('失败分级重试');
    const a = await addMaterial(batchId, 'P1', { proxy: false });
    const b = await addMaterial(batchId, 'P2', { proxy: false });
    const selling = makeSellingModel({
      extractError: () => selling.state.extractCalls === 1 ? new Error('fixture 提取失败') : null,
    });
    const vision = makeVisionModel({
      analyzeError: assetId => assetId === b.assetId && vision.state.analyzeCounts[b.assetId] === 1
        ? new Error('fixture 画面失败') : null,
    });
    const deps = depsFor({ selling: selling.model, vision: vision.model });
    const started = await preparation.startFormulaPreparation(db, P, batchId, { providerId: 'fixture' }, deps);
    const failedExtraction = await waitFor(() => {
      const view = preparation.readFormulaPreparationView(db, P, batchId);
      return view.run?.state === 'needs_action' && view.run.stages.extraction.state === 'failed' ? view : false;
    }, '提取失败需处理', 20_000);
    assert.equal(selling.state.extractCalls, 1);
    assert.equal(vision.state.analyzeCalls, 0, '提取失败不抢跑画面分析');
    assert.equal(failedExtraction.run?.stages.extraction.recovery.some(action => action.stage === 'extraction'), true);
    assert.equal(failedExtraction.run?.canRetry.extraction, true);
    assert.equal(failedExtraction.run?.canGenerateTopics, false);
    await preparation.retryFormulaPreparation(db, P, batchId,
      { runId: started.run!.runId, stage: 'extraction' }, deps);
    const analysisFailed = await waitFor(() => {
      const view = preparation.readFormulaPreparationView(db, P, batchId);
      return view.run?.state === 'needs_action' && view.run.stages.analysis.state === 'failed' ? view : false;
    }, '分析部分失败需处理', 30_000);
    assert.equal(selling.state.extractCalls, 2, '提取重试只多一次提取调用');
    assert.equal(vision.state.analyzeCalls, 2, 'A、B 各尝试一次');
    assert.equal(analysisFailed.run?.stages.analysis.counts.done, 1);
    assert.equal(analysisFailed.run?.stages.analysis.counts.failed, 1);
    assert.equal(analysisFailed.run?.stages.extraction.state, 'completed');
    const itemB = analysisFailed.run?.stages.analysis.items.find(item => item.bindingId === b.bindingId);
    assert.equal(itemB?.state, 'failed');
    assert.match(itemB?.error ?? '', /画面失败/);
    assert(itemB?.recovery.some(action => action.kind === 'retry_analysis' && action.bindingId === b.bindingId));
    assert.equal(analysisFailed.run?.stages.comparison.state, 'pending', '有失败项不启动对照');
    assert.equal(analysisFailed.run?.canGenerateTopics, false);
    const extractBefore = selling.state.extractCalls;
    const aCallsBefore = vision.state.analyzeCounts[a.assetId] ?? 0;
    await preparation.retryFormulaPreparation(db, P, batchId,
      { runId: started.run!.runId, stage: 'analysis', bindingId: b.bindingId }, deps);
    const done = await waitFor(() => {
      const view = preparation.readFormulaPreparationView(db, P, batchId);
      return view.run?.state === 'completed' ? view : false;
    }, '单条分析重试后完成', 30_000);
    assert.equal(selling.state.extractCalls, extractBefore, '分析重试不重做提取');
    assert.equal(vision.state.analyzeCounts[a.assetId] ?? 0, aCallsBefore, '已成功的 A 不重做');
    assert.equal(vision.state.analyzeCounts[b.assetId], 2, '只重试失败的 B 一次');
    assert.equal(done.run?.stages.analysis.counts.done, 2);
    assert.equal(done.run?.stages.analysis.counts.failed, 0);
    assert.equal(done.run?.stages.comparison.state, 'completed');
    assert.equal(done.run?.attempts.comparison, 1);
    assert.equal(done.run?.canGenerateTopics, true);
    console.log('  ✓ 6 提取/分析失败分级重试：提取失败不抢跑、分析单条只重试失败项、成功项不重做');
  }

  // ===========================================================================
  // 7. 对照失败只重试对照；改输入使旧对照回执失效；继续只补新增素材并重新对照一次
  // ===========================================================================
  async function testComparisonFailureRetryAndInputChange() {
    beginProject('p7');
    resetPreviewProxyQueueForTests(db);
    await addDetailPages(P, 1);
    const batchId = newBatch('对照重试与改输入');
    const a = await addMaterial(batchId, 'P1', { proxy: false });
    const library = addReadyLibraryForTest();
    const vision = makeVisionModel();
    const selling = makeSellingModel();
    seedCurrentAnalysis(batchId, a, library.libraryId, library.summary, vision.model);
    assert.equal(readFormulaMaterialNotes(db, P, batchId).items.find(item => item.bindingId === a.bindingId)?.needsVideoObservation,
      false, '预置当前库版本定向证据后无需重看画面');
    let failComparison = true;
    const deps = depsFor({
      selling: selling.model, vision: vision.model,
      readComparison: (dbArg, projectId, batchIdArg, options) => {
        if (failComparison) throw new Error('fixture 对照失败');
        return readViralSellingPointComparisonView(dbArg, projectId, batchIdArg, options);
      },
    });
    const started = await preparation.startFormulaPreparation(db, P, batchId, { providerId: 'fixture' }, deps);
    const failed = await waitFor(() => {
      const view = preparation.readFormulaPreparationView(db, P, batchId);
      return view.run?.state === 'needs_action' && view.run.stages.comparison.state === 'failed' ? view : false;
    }, '对照失败需处理', 25_000);
    assert.equal(failed.run?.stages.extraction.state, 'reused', '已有卖点库复用不重提');
    assert.equal(selling.state.extractCalls, 0);
    assert.equal(vision.state.analyzeCalls, 0, '已有当前证据不重复分析');
    assert.equal(failed.run?.canRetry.comparison, true);
    assert(failed.run?.stages.comparison.recovery.some(action => action.kind === 'retry_comparison'));
    assert.match(failed.run?.stages.comparison.message ?? '', /对照失败/);
    assert.equal(failed.run?.attempts.comparison, 1);
    assert.equal(failed.run?.canGenerateTopics, false);
    failComparison = false;
    await preparation.retryFormulaPreparation(db, P, batchId,
      { runId: started.run!.runId, stage: 'comparison' }, deps);
    const done = await waitFor(() => {
      const view = preparation.readFormulaPreparationView(db, P, batchId);
      return view.run?.state === 'completed' ? view : false;
    }, '重试对照完成', 25_000);
    assert.equal(done.run?.stages.comparison.state, 'completed');
    assert.equal(done.run?.attempts.comparison, 2, '对照只重试一次');
    assert.equal(vision.state.analyzeCalls, 0, '重试对照不重新分析');
    assert.equal(selling.state.extractCalls, 0, '重试对照不重新提取');
    assert.equal(done.run?.canGenerateTopics, true);
    // 改输入：追加新素材 → 旧对照回执失效，不开放选题；不自动付费推进
    const added = await addMaterial(batchId, 'P2', { proxy: false });
    const staleView = preparation.readFormulaPreparationView(db, P, batchId);
    assert.equal(staleView.run?.state, 'interrupted');
    assert.equal(staleView.run?.inputChanged, true);
    assert.equal(staleView.run?.staleReason, 'input_changed');
    assert.equal(staleView.run?.canGenerateTopics, false, '改输入后旧对照回执不得继续开放选题');
    assert.equal(staleView.canGenerateTopics, false);
    assert(staleView.run?.blockingReasons.some(reason => reason.includes('输入已变更')));
    // 显式继续：旧素材复用，只分析新增素材；新输入版本只对照一次并更新回执
    await preparation.resumeFormulaPreparation(db, P, batchId, { runId: started.run!.runId }, deps);
    const resumed = await waitFor(() => {
      const view = preparation.readFormulaPreparationView(db, P, batchId);
      return view.run?.state === 'completed' ? view : false;
    }, '改输入后继续完成', 30_000);
    assert.equal(selling.state.extractCalls, 0);
    assert.equal(vision.state.analyzeCalls, 1, '只为新增素材分析一次');
    assert.equal(vision.state.analyzeAssetIds[0], added.assetId);
    assert.equal(resumed.run?.inputChanged, false);
    assert.equal(resumed.run?.staleReason, null);
    assert.equal(resumed.run?.attempts.comparison, 3, '新输入版本重新对照一次并记录新回执');
    assert.notEqual(resumed.run?.stages.comparison.comparisonFingerprint, done.run?.stages.comparison.comparisonFingerprint);
    assert.equal(resumed.run?.canGenerateTopics, true);
    console.log('  ✓ 7 对照失败只重试对照；改输入使旧回执失效、继续后只补新增素材并重新对照一次');
  }

  // ===========================================================================
  // 8. 崩溃/重启/新 db 句柄续跑不重做成功项；双窗口同时开始只跑一次
  // ===========================================================================
  async function testRestartNewHandleResumeAndDualWindow() {
    beginProject('p8');
    resetPreviewProxyQueueForTests(db);
    await addDetailPages(P, 1);
    const batchId = newBatch('重启续跑');
    addReadyLibraryForTest();
    const a = await addMaterial(batchId, 'P1', { proxy: false });
    const b = await addMaterial(batchId, 'P2', { proxy: false });
    const bGate = Promise.withResolvers<void>();
    const bStarted = Promise.withResolvers<void>();
    const vision = makeVisionModel({ gate: async (assetId, signal) => {
      if (assetId !== b.assetId) return;
      bStarted.resolve();
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) { reject(signal.reason ?? new Error('aborted')); return; }
        const onAbort = () => reject(signal?.reason ?? new Error('aborted'));
        signal?.addEventListener('abort', onAbort, { once: true });
        bGate.promise.then(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, reject);
      });
    } });
    const selling = makeSellingModel();
    const deps = depsFor({ selling: selling.model, vision: vision.model });
    const started = await preparation.startFormulaPreparation(db, P, batchId, { providerId: 'fixture' }, deps);
    await waitPromise(bStarted.promise, 'B 分析开始（闸门拦住）', 30_000);
    await waitFor(() => {
      const itemA = readFormulaMaterialNotes(db, P, batchId).items.find(item => item.bindingId === a.bindingId);
      return itemA && !itemA.needsVideoObservation ? itemA : false;
    }, 'A 画面观察已保存', 20_000);
    assert.equal(vision.state.analyzeCounts[a.assetId], 1);
    assert.equal(vision.state.analyzeCounts[b.assetId], 1);
    preparation.detachFormulaPreparationWorkerForTests(db, P, batchId);
    await delay(150);
    const db2 = new Database(db.name);
    db2.pragma('foreign_keys=ON');
    try {
      const interruptedView = preparation.readFormulaPreparationView(db2, P, batchId);
      assert.equal(interruptedView.run?.state, 'interrupted', '重启后无活动 worker 显示中断可继续');
      assert.equal(interruptedView.run?.canGenerateTopics, false);
      assert(interruptedView.run?.recovery.some(action => action.kind === 'resume'), '提供继续入口');
      assert.equal(interruptedView.run?.inputChanged, false);
      const bCallsBefore = vision.state.analyzeCounts[b.assetId] ?? 0;
      await preparation.resumeFormulaPreparation(db2, P, batchId, { runId: started.run!.runId }, deps);
      bGate.resolve();
      const done = await waitFor(() => {
        const view = preparation.readFormulaPreparationView(db2, P, batchId);
        return view.run?.state === 'completed' ? view : false;
      }, '新句柄续跑完成', 40_000);
      assert.equal(done.run?.stages.analysis.state, 'completed');
      assert.equal(done.run?.stages.analysis.counts.done, 2);
      assert.equal(vision.state.analyzeCounts[a.assetId], 1, '续跑不重做已成功的 A');
      assert.ok((vision.state.analyzeCounts[b.assetId] ?? 0) > bCallsBefore, 'B 在续跑中重试');
      assert.equal(done.run?.canGenerateTopics, true);
      await waitFor(() => preparation.readFormulaPreparationView(db, P, batchId).run?.workerActive === false,
        '旧句柄看到 worker 结束', 10_000);
      const oldHandleView = preparation.readFormulaPreparationView(db, P, batchId);
      assert.equal(oldHandleView.run?.state, 'completed');
    } finally { db2.close(); }

    // 双窗口（两个数据库句柄）同时开始：共享同一运行，只调用一次模型
    beginProject('p8b');
    resetPreviewProxyQueueForTests(db);
    await addDetailPages(P, 1);
    const dualBatch = newBatch('双窗口');
    await addMaterial(dualBatch, 'P1', { proxy: false });
    const dualGate = Promise.withResolvers<void>();
    const dualStarted = Promise.withResolvers<void>();
    const sellingDual = makeSellingModel({ extractGate: dualGate.promise, extractStarted: () => dualStarted.resolve() });
    const visionDual = makeVisionModel();
    const depsDual = depsFor({ selling: sellingDual.model, vision: visionDual.model });
    const db3 = new Database(db.name);
    db3.pragma('foreign_keys=ON');
    try {
      const [v1, v2] = await Promise.all([
        preparation.startFormulaPreparation(db, P, dualBatch, { providerId: 'fixture' }, depsDual),
        preparation.startFormulaPreparation(db3, P, dualBatch, { providerId: 'fixture' }, depsDual),
      ]);
      assert.equal(v1.run?.runId, v2.run?.runId, '双窗口同时开始返回同一活动运行');
      await waitPromise(dualStarted.promise, '双窗口提取开始');
      dualGate.resolve();
      const dualDone = await waitFor(() => {
        const view = preparation.readFormulaPreparationView(db3, P, dualBatch);
        return view.run?.state === 'completed' ? view : false;
      }, '双窗口一次完成', 30_000);
      assert.equal(sellingDual.state.extractCalls, 1, '双窗口不重复调用提取模型');
      assert.equal(visionDual.state.analyzeCalls, 1, '双窗口不重复分析同一素材');
      assert.equal(dualDone.run?.attempts.comparison, 1);
    } finally { db3.close(); }
    console.log('  ✓ 8 崩溃/重启/新句柄：中断提示可继续，断点续跑不重做成功项；双窗口同时开始只跑一次');
  }

  // ===========================================================================
  // 9. 代理失败只重试代理；提取期间改输入使旧提取回包失效，继续按新详情页重提并完成；只读拒绝
  // ===========================================================================
  async function testProxyFailureRetryAndStaleExtractionInputChange() {
    beginProject('p9');
    resetPreviewProxyQueueForTests(db);
    await addDetailPages(P, 1);
    const batchId = newBatch('代理失败与改输入');
    setBatchPreviewMode(db, P, batchId, 'enabled');
    const a = await addMaterial(batchId, 'P1', { proxy: true });
    const b = await addMaterial(batchId, 'P2', { proxy: true });
    rememberSource(a); rememberSource(b);
    const proxy = proxyHarness();
    proxy.install();
    proxy.failNext(a.assetId);
    const extractGate = Promise.withResolvers<void>();
    const extractStarted = Promise.withResolvers<void>();
    const selling = makeSellingModel({ extractGate: extractGate.promise, extractStarted: () => extractStarted.resolve() });
    const vision = makeVisionModel();
    const deps = depsFor({ selling: selling.model, vision: vision.model });
    const started = await preparation.startFormulaPreparation(db, P, batchId, { providerId: 'fixture' }, deps);
    await waitPromise(extractStarted.promise, '提取开始（代理失败场景）');
    const proxyFailed = await waitFor(() => {
      const view = preparation.readFormulaPreparationView(db, P, batchId);
      return getPreviewProxyRow(db, P, a.assetId)?.status === 'failed' && view.run?.stages.proxies.counts.failed === 1
        ? view : false;
    }, 'A 代理失败', 30_000);
    await waitFor(() => isProxyReadable(getPreviewProxyRow(db, P, b.assetId)), 'B 代理继续并成功', 30_000);
    const failedProxyView = preparation.readFormulaPreparationView(db, P, batchId);
    assert.equal(failedProxyView.run?.stages.proxies.items.find(item => item.assetId === a.assetId)?.state, 'failed');
    assert.equal(failedProxyView.run?.stages.proxies.counts.done, 1, 'B 已就绪');
    assert(failedProxyView.run?.stages.proxies.recovery.some(action => action.kind === 'retry_proxy' && action.assetId === a.assetId),
      '代理失败给单条重试入口');
    assert.equal(failedProxyView.run?.canRetry.proxy, true);
    assert.equal(vision.state.analyzeCalls, 0, '卖点库未就绪不分析');
    // 只重试 A 的代理（B 已就绪不重做）
    await preparation.retryFormulaPreparation(db, P, batchId,
      { runId: started.run!.runId, stage: 'proxy', assetId: a.assetId }, deps);
    await waitFor(() => isProxyReadable(getPreviewProxyRow(db, P, a.assetId)), 'A 代理重试成功', 30_000);
    assert.equal(proxyFailed.run?.stages.proxies.counts.failed, 1);
    // 提取仍在跑时追加内容不同的详情页：旧提取回包不得被当作当前输入结果发布/分析
    await addVariantDetailPage(P, 'v2');
    const staleDuringExtraction = await waitFor(() => {
      const view = preparation.readFormulaPreparationView(db, P, batchId);
      return view.run?.state === 'interrupted' ? view : false;
    }, '提取期间改输入标为中断', 10_000);
    assert.equal(staleDuringExtraction.run?.inputChanged, true);
    assert.equal(staleDuringExtraction.run?.canGenerateTopics, false);
    extractGate.resolve();
    await waitFor(() => {
      const library = readSellingPointsView(db, P).library;
      const current = detailPageSourceFingerprint(db, P);
      return library && library.report.sourceFingerprint && library.report.sourceFingerprint !== current ? library : false;
    }, '旧提取发布的是旧详情页版本（已过期）', 30_000);
    await delay(250);
    const stillInterrupted = preparation.readFormulaPreparationView(db, P, batchId);
    assert.equal(stillInterrupted.run?.state, 'interrupted', '旧提取回包不得把当前输入标为完成');
    assert.equal(stillInterrupted.run?.stages.extraction.state, 'waiting', '旧库不冒充当前详情页的库');
    assert.equal(stillInterrupted.run?.stages.comparison.state, 'pending');
    assert.equal(stillInterrupted.run?.canGenerateTopics, false);
    assert.equal(vision.state.analyzeCalls, 0, '旧库不用于当前输入的付费分析');
    const extractBeforeResume = selling.state.extractCalls;
    // 显式继续：按新详情页重新提取（旧版本保留为历史），再分析已就绪代理的两条素材
    await preparation.resumeFormulaPreparation(db, P, batchId, { runId: started.run!.runId }, deps);
    const done = await waitFor(() => {
      const view = preparation.readFormulaPreparationView(db, P, batchId);
      return view.run?.state === 'completed' ? view : false;
    }, '改详情页后重提并完成', 60_000);
    assert.equal(selling.state.extractCalls, extractBeforeResume + 2,
      `只为当前详情页重新提取一次（两张详情页各一次提取调用；之前 ${extractBeforeResume}，现在 ${selling.state.extractCalls}）`);
    assert.ok(readSellingPointsView(db, P).libraries.length >= 2, '旧卖点库版本保留为历史');
    assert.equal(vision.state.analyzeCalls, 2, '当前库版本下两条素材各分析一次');
    assert.equal(done.run?.stages.comparison.state, 'completed');
    assert.equal(done.run?.attempts.comparison, 1);
    assert.equal(done.run?.canGenerateTopics, true);

    // 只读/锁定批次：所有控制入口拒绝，读取仍可用
    const lockedBatch = newBatch('只读拒绝');
    const lockedVersion = createBatchProductionVersion(db, lockedBatch, { copyCount: 1 });
    db.prepare("UPDATE live_mixcut_production_versions SET inputState='frozen' WHERE id=?").run(lockedVersion);
    const conflictCode = (error: unknown) => (error as { code?: string })?.code === 'conflict';
    await assert.rejects(preparation.startFormulaPreparation(db, P, lockedBatch, { providerId: 'fixture' }), conflictCode);
    assert.throws(() => preparation.stopFormulaPreparation(db, P, lockedBatch, { runId: 'x' }), conflictCode);
    await assert.rejects(preparation.resumeFormulaPreparation(db, P, lockedBatch, { runId: 'x' }), conflictCode);
    await assert.rejects(preparation.retryFormulaPreparation(db, P, lockedBatch, { runId: 'x', stage: 'comparison' }), conflictCode);
    assert.throws(() => preparation.prioritizeFormulaPreparationProxy(db, P, lockedBatch, { assetId: 'x' }), conflictCode);
    const lockedView = preparation.readFormulaPreparationView(db, P, lockedBatch);
    assert.equal(lockedView.editable, false);
    assert.equal(lockedView.run, null);
    console.log('  ✓ 9 代理失败单条重试、提取期间改输入使旧回包失效并按新详情页重提、只读拒绝');
  }

  await testStartParallelAndPerItemContinuation();
  await testIdempotentAutoCompareAndReuse();
  await testSkippedBatchProxyAndPartialMissing();
  await testProxyPriorityAndProxyFirstOrder();
  await testStopKeepsSharedProxyAndExtraction();
  await testStageFailuresAndScopedRetry();
  await testComparisonFailureRetryAndInputChange();
  await testRestartNewHandleResumeAndDualWindow();
  await testProxyFailureRetryAndStaleExtractionInputChange();
  console.log('PASS 工单05 准备编排：启动并行/按条接续/幂等/跳过代理/优先/共享停止/失败重试/改输入/重启恢复/只读拒绝');
} finally {
  for (const timer of timers) clearTimeout(timer);
  try { (await import('../lib/db.ts')).closeDb(); } catch { /* 未打开或已关闭 */ }
  try { db.close(); } catch { /* 已关闭 */ }
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* Windows 句柄释放稍慢 */ }
}
