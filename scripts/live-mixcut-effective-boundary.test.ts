import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { VideoContentAnalysis } from '../lib/media-core/adapters/video-analysis.ts';
import type { FormulaGenerationRequest } from '../lib/live-mixcut/formula/generation.ts';
import type { FormulaSelection } from '../lib/live-mixcut/formula/selection.ts';

/**
 * 验证旧视觉边界及未启用 Luna 的兼容调用；新生成只接受人工范围或当前 Luna 事实。
 *
 * 真实 SQLite、真实 ffmpeg 媒体；画面模型是可控制替身，边界解析走生产代码。
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-effective-boundary-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY = 'fixture-asr';
process.env.FINAL_EDIT_ALIGNMENT_BASE_URL = 'https://alignment.example';
process.env.FINAL_EDIT_ALIGNMENT_API_KEY = 'fixture';
const db = new Database(path.join(root, 'effective-boundary.db'));
const US = 1_000_000;

try {
  db.pragma('foreign_keys=ON');
  db.exec(`CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','有效片段');`);
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { readFormulaMaterialNotes, organizeFormulaMaterialNotes } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
  const { saveFormulaAssetRanges, readFormulaAssetRanges } = await import('../lib/live-mixcut/formula/asset-ranges.ts');
  const { saveFormulaMaterialDetails } = await import('../lib/live-mixcut/formula/material-details.ts');
  const {
    formulaMaterialAnalysisGap, isCurrentFormulaAnalysis, pickFormulaUsableRange,
    readFormulaMaterialAnalysis, saveFormulaMaterialAnalysis,
  } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const {
    readVideoEffectiveBoundary, videoEffectiveUsableRanges, videoBoundaryReviewNeeded,
    videoFrameCoverageProblems,
    VIDEO_BOUNDARY_ANALYSIS_METHOD, VIDEO_ACTION_ANALYSIS_METHOD, VIDEO_BOUNDARY_REVIEW_METHOD,
  } = await import('../lib/media-core/adapters/video-analysis.ts');
  type VideoFrameCoverage = import('../lib/media-core/adapters/video-analysis.ts').VideoFrameCoverage;
  const { captureFormulaGenerationMaterialSnapshot } = await import('../lib/live-mixcut/formula/generation-materials.ts');
  const { captureFormulaSpeechService } = await import('../lib/live-mixcut/formula/speech-provider.ts');
  const { buildFormulaSchedulingMaterials } = await import('../lib/live-mixcut/formula/pipeline-v2.ts');
  const { assignFormulaVoice } = await import('../lib/live-mixcut/scheduling/voice.ts');
  const { arrangeFormulaTime } = await import('../lib/live-mixcut/scheduling/arrange-time.ts');

  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  assert.equal(VIDEO_BOUNDARY_ANALYSIS_METHOD, 'boundary-frames/5', 'Luna 边界与首末帧覆盖合并后使用新的分析版本');
  assert.equal(VIDEO_ACTION_ANALYSIS_METHOD, VIDEO_BOUNDARY_ANALYSIS_METHOD, '旧导入常量保留为同值别名');
  assert.equal(VIDEO_BOUNDARY_REVIEW_METHOD, 'boundary-review/3', '运动边界复核口径变化后递增复核方法版本');

  let colorSeed = 0x304050;
  async function video(name: string, seconds = 4): Promise<string> {
    colorSeed = (colorSeed + 0x101010) & 0xffffff;
    const file = path.join(root, `${name}.mp4`);
    await runFfmpeg(['-f', 'lavfi', '-i', `color=0x${colorSeed.toString(16).padStart(6, '0')}:s=64x64:r=25:d=${seconds}`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
    return registerManagedCopy(db, 'p', { sourcePath: file });
  }

  const stepUs = 250_000;
  const frames = Array.from({ length: 17 }, (_, index) => ({ index: index + 1, timeUs: index * stepUs }));

  function coverageFor(observed: readonly { timeUs: number }[], step = stepUs,
    overrides: Partial<VideoFrameCoverage> = {}): VideoFrameCoverage {
    const firstFrameUs = observed[0]?.timeUs ?? 0;
    const lastFrameUs = observed[observed.length - 1]?.timeUs ?? 0;
    const gaps = observed.slice(1).map((frame, index) => frame.timeUs - observed[index].timeUs);
    return {
      frameCount: observed.length, firstFrameUs, lastFrameUs,
      frameTimesUs: observed.map(frame => frame.timeUs),
      firstDecodableUs: firstFrameUs, lastDecodableUs: lastFrameUs,
      coversFirst: true, coversLast: true,
      stepUs: step, maxGapUs: gaps.length ? Math.max(...gaps) : 0,
      problems: [], ...overrides,
    };
  }

  function analysisFor(rawEffectiveRange: unknown, overrides: {
    summary: string; durationUs?: number; action?: VideoContentAnalysis['action'];
    folders?: string[]; speech?: VideoContentAnalysis['speechObservation'];
    coverage?: VideoFrameCoverage;
  }): VideoContentAnalysis {
    const durationUs = overrides.durationUs ?? 4 * US;
    const coverage = overrides.coverage ?? coverageFor(frames);
    const boundary = readVideoEffectiveBoundary(rawEffectiveRange, frames, durationUs, stepUs, coverage);
    return {
      method: VIDEO_BOUNDARY_ANALYSIS_METHOD,
      durationUs,
      frameStepUs: stepUs,
      frameCoverage: coverage,
      summary: overrides.summary,
      sellingPoints: [],
      semanticTags: [],
      qualityIssues: [],
      coverFrameTimesUs: [],
      usableRanges: videoEffectiveUsableRanges(boundary),
      scenes: [{ startUs: 0, endUs: durationUs, description: overrides.summary, labels: [], qualityScore: 1 }],
      boundary,
      ...(overrides.action ? { action: overrides.action } : {}),
      ...(overrides.folders ? { folders: overrides.folders } : {}),
      ...(overrides.speech ? { speech: overrides.speech } : {}),
    };
  }

  function modelFor(rawEffectiveRange: unknown, overrides: Parameters<typeof analysisFor>[1]) {
    return {
      id: `boundary-${Math.random()}`, name: '边界视觉', model: 'boundary/1',
      analyze: async () => analysisFor(rawEffectiveRange, overrides),
    };
  }

  const batch = createBatchProduction(db, 'p', '边界批次', undefined, { planningMode: 'formula' });

  async function analyze(bindingId: string, model: ReturnType<typeof modelFor>) {
    const revision = readFormulaMaterialNotes(db, 'p', batch).revision;
    return organizeFormulaMaterialNotes(db, 'p', batch, { expectedRevision: revision, bindingIds: [bindingId] }, model);
  }

  // 票 03：复核后的 reviewed_* 边界继续派生有效片段，并保留复核前后记录。
  {
    const base = readVideoEffectiveBoundary({ kind: 'partial', startFrame: 5, endFrame: 13,
      startEvidence: ['正式开始'], endEvidence: ['正式结束'], reason: '' }, frames, 4 * US, stepUs);
    const review = {
      method: VIDEO_BOUNDARY_REVIEW_METHOD, status: 'reviewed' as const, kind: 'partial' as const, reason: '',
      evidence: { startReason: '', endReason: '', startEvidence: [], endEvidence: [] },
      audio: { used: true, cueCount: 2 },
      before: { status: base.status, startUs: base.startUs, endUs: base.endUs },
      after: { status: 'reviewed_partial' as const, startUs: base.startUs, endUs: base.endUs },
    };
    const reviewedPartial = { ...base, status: 'reviewed_partial' as const,
      evidence: { ...base.evidence, reviewed: true, usedAudioEvidence: true }, review };
    assert.deepEqual(videoEffectiveUsableRanges(reviewedPartial),
      [{ startUs: US, endUs: 3 * US + Math.round(stepUs / 2), qualityScore: 1 }]);
    assert.equal(videoBoundaryReviewNeeded({ boundary: reviewedPartial, durationUs: 4 * US, frameStepUs: stepUs }), false,
      '已复核的边界不再重复复核');
    const reviewedEntire = { ...base, status: 'reviewed_entire' as const, startUs: 0, endUs: 4 * US,
      evidence: { ...base.evidence, reviewed: true } };
    assert.deepEqual(videoEffectiveUsableRanges(reviewedEntire),
      [{ startUs: 0, endUs: 4 * US, qualityScore: 1 }]);
    assert.equal(videoBoundaryReviewNeeded({ boundary: base, durationUs: 4 * US, frameStepUs: stepUs }), false,
      '普通部分区间和已复核边界不重复复核');
    // 票 03：复核方法升级后，旧复核结果只在显式分析时补复核，不能冒充现行口径。
    const oldReview = { ...reviewedPartial, review: { ...review, method: 'boundary-review/2' } };
    assert.equal(videoBoundaryReviewNeeded({ boundary: oldReview, durationUs: 4 * US, frameStepUs: stepUs }), true,
      '旧复核方法的结果要补复核');
    const currentReview = { ...reviewedPartial, review: { ...review, method: VIDEO_BOUNDARY_REVIEW_METHOD } };
    assert.equal(videoBoundaryReviewNeeded({ boundary: currentReview, durationUs: 4 * US, frameStepUs: stepUs }), false,
      '现行复核方法的结果不重复复核');
  }

  // 票 03：分析方法升级后，旧边界只在显式分析时补齐；读取/浏览不调用模型。
  {
    const asset = await video('old-method');
    const binding = registerFormulaAssetBinding(db, 'p', batch, { assetId: asset, sourcePath: '素材/G13_旧运动方法.mp4' });
    saveFormulaMaterialAnalysis(db, 'p', {
      contentFingerprint: binding.contentFingerprint,
      analysis: {
        ...analysisFor({ kind: 'entire', startEvidence: ['全程正式'], endEvidence: ['全程正式'], reason: '' },
          { summary: '旧运动方法结果' }),
        method: 'boundary-frames/3',
      },
      provider: { id: 'fixture', name: '边界视觉', model: 'boundary/1' },
    });
    const viewed = readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === asset)!;
    assert.equal(viewed.analysis?.legacy, true, '旧运动方法不冒充现行分析');
    const note = readFormulaMaterialNotes(db, 'p', batch).items.find(candidate => candidate.bindingId === binding.id)!;
    assert.equal(note.needsModel, true, '旧运动方法在显式分析时算缺口');
    assert.equal(note.analysis?.legacy, true);
    const explicitModel = modelFor(
      { kind: 'partial', startFrame: 5, endFrame: 13, startEvidence: ['晃动稳定后'], endEvidence: ['回拉前'], reason: '' },
      { summary: '显式分析后的新方法结果' });
    await analyze(binding.id, explicitModel);
    const current = readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === asset)!;
    assert.equal(current.analysis?.legacy, false, '显式分析后补成现行方法');
    assert.equal(current.analysis?.boundary?.status, 'automatic');
    assert.equal(current.analysis?.boundary?.policy?.method, 'filming-commands/1');
    assert.deepEqual([current.usableInUs, current.usableOutUs], [US, 3 * US],
      '未启用 Luna 的兼容分析按原片首尾一秒规则取段');
    assert.equal(formulaMaterialAnalysisGap(db, 'p', batch, ['G13']).missingSources, 1,
      '兼容分析结果不能满足新规则生成要求');
    const raw = readFormulaMaterialAnalysis(db, 'p', binding.contentFingerprint)!.analysis;
    assert.equal(raw.method, VIDEO_BOUNDARY_ANALYSIS_METHOD, '显式分析写入现行方法版本');
    assert.equal(isCurrentFormulaAnalysis(raw), true);
  }

  // 票 02：整段结论必须有真实首尾覆盖；部分区间不得扩到未观察的结尾。
  {
    // 没有覆盖字段的历史四参数调用保留旧视觉语义。新版复核要求有覆盖记录。
    const entireResponse = { kind: 'entire', reason: '模型说整段' };
    assert.equal(readVideoEffectiveBoundary(entireResponse, frames, 4 * US, stepUs).status, 'model_entire');
    assert.deepEqual(videoFrameCoverageProblems(undefined, frames, 4 * US), ['缺少端点覆盖记录']);
    const uncovered = readVideoEffectiveBoundary(entireResponse, frames, 4 * US, stepUs,
      coverageFor(frames, stepUs, { coversFirst: false, coversLast: false }));
    assert.equal(uncovered.status, 'incomplete');
    assert.equal(uncovered.startUs, null);
    assert.equal(uncovered.endUs, null, '端点证据不足时不能输出完整文件范围');
    assert(uncovered.corrections.some(item => /端点|首尾|覆盖/.test(item)),
      `要留下可核对的未完成原因，实际 ${JSON.stringify(uncovered.corrections)}`);

    // 首帧看到了、末帧没看到：仍不能整段。
    const missingTail = readVideoEffectiveBoundary({ kind: 'entire', reason: '模型说整段' }, frames, 4 * US, stepUs,
      coverageFor(frames, stepUs, { lastDecodableUs: 4_200_000, coversLast: false }));
    assert.equal(missingTail.status, 'incomplete');
    assert(missingTail.corrections.some(item => /最后可解码|端点|末帧/.test(item)));

    const fullCoverage = coverageFor(frames, stepUs);
    assert.deepEqual(videoFrameCoverageProblems(fullCoverage, frames, 4 * US), []);
    assert.equal(fullCoverage.frameCount, frames.length);
    assert.equal(fullCoverage.firstFrameUs, 0);
    assert.equal(fullCoverage.lastFrameUs, 4 * US);
    const entire = readVideoEffectiveBoundary({ kind: 'entire', reason: '模型说整段' }, frames, 4 * US, stepUs,
      fullCoverage);
    assert.equal(entire.status, 'model_entire', '真实覆盖首尾且模型说整段时才能整段有效');
    assert.deepEqual([entire.startUs, entire.endUs], [0, 4 * US]);

    // 覆盖记录与实际图片数量不一致：帧号不可信。
    const mismatched = readVideoEffectiveBoundary({ kind: 'entire', reason: '模型说整段' }, frames, 4 * US, stepUs,
      { ...fullCoverage, frameCount: frames.length - 1 });
    assert.equal(mismatched.status, 'incomplete');
    assert(mismatched.corrections.some(item => /不一致/.test(item)));

    // 图片时间非递增：部分区间也不能换算。
    const broken = frames.map((frame, index) => index === 3 ? { ...frame, timeUs: 100_000 } : frame);
    const brokenCoverage = { ...fullCoverage, frameCount: broken.length,
      firstFrameUs: broken[0].timeUs, lastFrameUs: broken[broken.length - 1].timeUs };
    const nonMonotonic = readVideoEffectiveBoundary({ kind: 'partial', startFrame: 2, endFrame: 13 },
      broken, 4 * US, stepUs, brokenCoverage);
    assert.equal(nonMonotonic.status, 'incomplete');
    assert(nonMonotonic.corrections.some(item => /递增|帧号/.test(item)));

    // endFrame 是最后一张，但没看到文件末尾：终点停在最后一张，不写 durationUs。
    const shortTail = readVideoEffectiveBoundary({ kind: 'partial', startFrame: 1, endFrame: 17 },
      frames, 4_200_000, stepUs, coverageFor(frames, stepUs, { lastDecodableUs: 4_200_000, coversLast: false }));
    assert.equal(shortTail.status, 'partial');
    assert.equal(shortTail.endUs, 4 * US, '未观察文件末尾时不能把终点扩到 durationUs');

    // 确实看到最后可解码画面：才允许用 durationUs 收尾。
    const coveredTail = readVideoEffectiveBoundary({ kind: 'partial', startFrame: 1, endFrame: 17 },
      frames, 4_200_000, stepUs, coverageFor(frames, stepUs, { lastDecodableUs: 4 * US, coversLast: true }));
    assert.equal(coveredTail.status, 'partial');
    assert.equal(coveredTail.endUs, 4_200_000);

    // 实际图片间隔不均匀时，终点取下一张已观察到的不可用画面的中点，不越过它。
    const irregular = [
      { index: 1, timeUs: 0 }, { index: 2, timeUs: 400_000 }, { index: 3, timeUs: 1_000_000 },
      { index: 4, timeUs: 1_900_000 }, { index: 5, timeUs: 2_500_000 },
    ];
    const irregularCoverage = coverageFor(irregular, 500_000);
    const irregularPartial = readVideoEffectiveBoundary({ kind: 'partial', startFrame: 2, endFrame: 4 },
      irregular, 3_000_000, 500_000, irregularCoverage);
    assert.equal(irregularPartial.status, 'partial');
    assert.equal(irregularPartial.startUs, 400_000, '起点就是第一张实际可用图片的时间');
    assert.equal(irregularPartial.endUs, 2_200_000, '终点不能越过下一张已观察到的画面');
  }

  // a) 模型明确整段有效。
  {
    const asset = await video('m57-entire');
    const binding = registerFormulaAssetBinding(db, 'p', batch, { assetId: asset, sourcePath: '素材/M57_整体展示.mp4' });
    const model = modelFor({ kind: 'entire', startFrame: 1, endFrame: 17, startEvidence: ['构图已就位'], endEvidence: ['表达完成'], reason: '全程正式展示' },
      { summary: '整段产品展示' });
    await analyze(binding.id, model);
    const item = readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === asset)!;
    assert.equal(item.analysis?.boundary?.status, 'automatic');
    assert.deepEqual([item.usableInUs, item.usableOutUs], [US, 3 * US], '模型整段建议不覆盖首尾一秒规则');
    assert.deepEqual(pickFormulaUsableRange(analysisFor(
      { kind: 'entire', startFrame: 1, endFrame: 17, startEvidence: [], endEvidence: [], reason: '' },
      { summary: '整段产品展示' })), { inUs: 0, outUs: 4 * US });
    assert.equal(formulaMaterialAnalysisGap(db, 'p', batch, ['M57']).missingSources, 1,
      '旧视觉边界可浏览，但不能冒充新 Luna 流程完成');
  }

  // b) M56 类持续人物状态：整段都是正式表演时整段有效是合法结果，动作打点照常保存。
  {
    const asset = await video('m56-continuous');
    const binding = registerFormulaAssetBinding(db, 'p', batch, { assetId: asset, sourcePath: '素材/M56_人物看手机.mp4' });
    const action = { description: '人物靠着看手机', seen: true, kind: 'continuous' as const, startUs: 0, doneUs: null,
      endUs: 4 * US, prepUs: null, reason: '全程持续', stepUs };
    const model = modelFor({ kind: 'entire', startFrame: 1, endFrame: 17, startEvidence: ['正式状态从开始就在'], endEvidence: ['文件结束仍在正式内容'], reason: '全程正式表演' },
      { summary: '人物持续看手机', action });
    await analyze(binding.id, model);
    const item = readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === asset)!;
    assert.equal(item.analysis?.boundary?.status, 'automatic');
    assert.deepEqual([item.usableInUs, item.usableOutUs], [US, 3 * US], '持续动作不改变自动边界');
    assert.equal(item.analysis?.action?.kind, 'continuous', '动作打点继续完整保存');
    assert.equal(item.analysis?.action?.seen, true);
    assert.equal(readFormulaMaterialNotes(db, 'p', batch).items.find(candidate => candidate.bindingId === binding.id)?.analysis?.action?.kind,
      'continuous', '素材资料仍能读到动作打点');
  }

  // c) M8 类：推镜从 0 秒开始，但前段门框遮挡；有效片段后移，动作打点仍是 0 秒开始。
  {
    const asset = await video('m8-occluded');
    const binding = registerFormulaAssetBinding(db, 'p', batch, { assetId: asset, sourcePath: '素材/M8_推镜_开头门框遮挡.mp4' });
    const action = { description: '镜头推近产品', seen: true, kind: 'continuous' as const, startUs: 0, doneUs: null,
      endUs: 4 * US, prepUs: [0, 750_000] as [number, number], reason: '第一帧已经在推镜', stepUs };
    const model = modelFor({
      kind: 'partial', startFrame: 5, endFrame: 13,
      startEvidence: ['门框遮挡结束', '产品完整入画'], endEvidence: ['正式运镜结束', '镜头开始撤离'],
      reason: '开头 1 秒门框挡住画面',
    }, { summary: '推镜展示产品', action });
    await analyze(binding.id, model);
    const item = readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === asset)!;
    assert.equal(item.analysis?.boundary?.status, 'automatic');
    assert.equal(item.usableInUs, US, '有效片段从正式画面可用处开始，不因 0 秒已在推镜而整段有效');
    assert.equal(item.usableOutUs, 3 * US, '终点取最后可用帧和下一帧的中点');
    assert.equal(item.analysis?.action?.startUs, 0, '动作打点仍从 0 秒开始，单独保存');
    assert.equal(item.analysis?.action?.prepUs?.[1], 750_000);
    const detail = readFormulaMaterialNotes(db, 'p', batch).items.find(candidate => candidate.bindingId === binding.id)!;
    assert.equal(detail.analysis?.action?.startUs, 0, '动作打点在素材资料里照常可见');
    assert.deepEqual(detail.analysis?.boundary?.evidence.startEvidence, []);
    assert.equal(detail.analysis?.boundary?.evidence.usedAudioEvidence, false);
    assert.equal(detail.analysis?.boundary?.evidence.reviewed, false);
  }

  // d) 离散动作的走来/等待/倒数仍被排除，不因正片边界概念回流。
  {
    const asset = await video('p76-discrete');
    const binding = registerFormulaAssetBinding(db, 'p', batch, { assetId: asset, sourcePath: '素材/P76_走来坐下.mp4' });
    const action = { description: '坐下', seen: true, kind: 'discrete' as const, startUs: 1_250_000, doneUs: 2_000_000,
      endUs: 3_000_000, prepUs: [250_000, 1_200_000] as [number, number], reason: '身体开始下沉', stepUs };
    const model = modelFor({
      kind: 'partial', startFrame: 6, endFrame: 13,
      startEvidence: ['人物已就位并开始正式表演'], endEvidence: ['动作完成后退场'],
      reason: '前面走来和等待是铺垫',
    }, { summary: '人物走来坐下', action });
    await analyze(binding.id, model);
    const item = readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === asset)!;
    assert.equal(item.usableInUs, US, '自动边界不由动作打点决定');
    assert(item.usableInUs! < action.startUs, '动作打点独立保留给排时间');
    assert.equal(item.analysis?.action?.startUs, 1_250_000, '离散动作打点仍按关键动作开始');
    assert.equal(item.analysis?.action?.prepUs?.[0], 250_000);
  }

  // e) 缺字段、非法帧号、顺序错误、无法确定 → incomplete；不再整段兜底，其他资料保留。
  {
    const cases: Array<{ raw: unknown; label: string; correction: RegExp }> = [
      { raw: undefined, label: '缺字段', correction: /effectiveRange|缺少/ },
      { raw: { kind: 'partial', startFrame: 99, endFrame: 13, startEvidence: [], endEvidence: [], reason: '' }, label: '非法帧号', correction: /帧号/ },
      { raw: { kind: 'partial', startFrame: 12, endFrame: 4, startEvidence: [], endEvidence: [], reason: '' }, label: '顺序错误', correction: /顺序|起点/ },
      { raw: { kind: 'uncertain', startFrame: 1, endFrame: 13, startEvidence: [], endEvidence: [], reason: '看不准' }, label: '无法确定', correction: /无法确定|uncertain/ },
      { raw: { kind: 'invalid-kind', startFrame: 1, endFrame: 13 }, label: 'kind 非法', correction: /kind/ },
    ];
    for (const item of cases) {
      const boundary = readVideoEffectiveBoundary(item.raw, frames, 4 * US, stepUs);
      assert.equal(boundary.status, 'incomplete', `${item.label} 必须记为 incomplete`);
      assert.equal(boundary.startUs, null);
      assert.equal(boundary.endUs, null);
      assert(boundary.corrections.length > 0, `${item.label} 要留下程序修正记录`);
      assert(boundary.corrections.some(correction => item.correction.test(correction)),
        `${item.label} 的修正记录应可核对，实际 ${JSON.stringify(boundary.corrections)}`);
      assert.deepEqual(videoEffectiveUsableRanges(boundary), [], `${item.label} 绝不回退整段`);
      const analysis = analysisFor(item.raw, { summary: '缺边界的素材' });
      assert.equal(pickFormulaUsableRange(analysis), null, `${item.label} 不能给出可用区间`);
    }

    const asset = await video('incomplete');
    const binding = registerFormulaAssetBinding(db, 'p', batch, { assetId: asset, sourcePath: '素材/G9_边界缺失.mp4' });
    const model = modelFor(undefined, { summary: '边界缺失但画面说明可保留', folders: ['selling_process'] });
    const notes = await analyze(binding.id, model);
    const item = readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === asset)!;
    assert.equal(item.analysis?.boundary?.status, 'automatic');
    assert.deepEqual([item.usableInUs, item.usableOutUs], [US, 3 * US], '视觉未给边界时照常使用本地规则');
    assert.equal(item.description, '边界缺失但画面说明可保留', '说明等其他资料仍保留');
    assert.deepEqual(item.folders, ['selling_process'], '用途资料仍保留');
    assert.equal(formulaMaterialAnalysisGap(db, 'p', batch, ['G9']).missingSources, 1,
      '旧视觉边界仍是新流程缺口');
    const detail = notes.items.find(candidate => candidate.bindingId === binding.id)!;
    assert.equal(detail.analysis?.boundary?.status, 'automatic');
    assert.equal(detail.profile?.content.description, '边界缺失但画面说明可保留');
    assert.equal(detail.needsModel, true,
      'a current sparse observation without new Luna facts requires the explicit two-stage boundary run');
    // 再次显式分析可以修复 incomplete 结果；同方法只在「未完成」时允许覆盖。
    await analyze(binding.id, modelFor(
      { kind: 'partial', startFrame: 5, endFrame: 13, startEvidence: ['门框结束'], endEvidence: ['正式结束'], reason: '重试成功' },
      { summary: '重试后补全边界' }));
    const repaired = readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === asset)!;
    assert.equal(repaired.analysis?.boundary?.status, 'automatic', '再次分析仍使用本地规则');
    assert.deepEqual([repaired.usableInUs, repaired.usableOutUs], [US, 3 * US]);
    assert.equal(formulaMaterialAnalysisGap(db, 'p', batch, ['G9']).missingSources, 1);
  }

  // f) 人工有效片段优先；重分析不覆盖人工区间。
  {
    const asset = await video('manual-range');
    const binding = registerFormulaAssetBinding(db, 'p', batch, { assetId: asset, sourcePath: '素材/G10_人工区间.mp4' });
    const model = modelFor({ kind: 'partial', startFrame: 5, endFrame: 13, startEvidence: ['正式开始'], endEvidence: ['正式结束'], reason: '' },
      { summary: '人工确认前的分析' });
    await analyze(binding.id, model);
    const ranges = readFormulaAssetRanges(db, 'p', batch);
    const rangeItem = ranges.items.find(candidate => candidate.assetId === asset)!;
    await saveFormulaAssetRanges(db, 'p', batch, {
      assetId: asset, contentFingerprint: binding.contentFingerprint, expectedInputRevision: ranges.inputRevision,
      expectedRangeRevision: rangeItem.saved?.revision ?? 0, confirmed: true,
      ranges: [{ inUs: 500_000, outUs: 2_500_000 }],
    });
    const before = readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === asset)!;
    assert.deepEqual([before.usableInUs, before.usableOutUs], [520_000, 2_480_000],
      '人工有效片段优先，并按完整输出帧向内对齐用于预览');
    assert.equal(before.range?.ranges[0]?.inUs, 500_000);

    // 模拟一次明确重分析（同方法只留第一份，先删掉旧结果再写入）。
    db.prepare('DELETE FROM live_mixcut_formula_material_analysis WHERE projectId=? AND contentFingerprint=?')
      .run('p', binding.contentFingerprint);
    saveFormulaMaterialAnalysis(db, 'p', {
      contentFingerprint: binding.contentFingerprint,
      analysis: analysisFor({ kind: 'entire', startFrame: 1, endFrame: 17, startEvidence: ['整段'], endEvidence: ['整段'], reason: '' },
        { summary: '重分析后的整段结果' }),
      provider: { id: 'fixture', name: '边界视觉', model: 'boundary/1' },
    });
    const after = readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === asset)!;
    assert.deepEqual([after.usableInUs, after.usableOutUs], [520_000, 2_480_000], '重分析不覆盖人工区间');
    assert.equal(after.analysis?.boundary?.status, 'model_entire',
      'stored observation keeps its own version while the manual range remains effective');
    assert.equal(after.range?.ranges[0]?.inUs, 500_000);
  }

  // g) 生成快照与排时间只取 boundary 内区间；动作完成加 0.5 秒也不越界。
  {
    const asset = await video('schedule-boundary');
    const binding = registerFormulaAssetBinding(db, 'p', batch, { assetId: asset, sourcePath: '素材/G11_排时间边界.mp4' });
    const action = { description: '手按产品', seen: true, kind: 'discrete' as const, startUs: 1_000_000, doneUs: 2_900_000,
      endUs: 3_400_000, prepUs: null, reason: '手已经按下去', stepUs };
    const model = modelFor({ kind: 'partial', startFrame: 5, endFrame: 13, startEvidence: ['产品就位'], endEvidence: ['撤镜前'], reason: '' },
      { summary: '排时间边界素材', action });
    await analyze(binding.id, model);
    const viewItem = readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === asset)!;
    assert.deepEqual([viewItem.usableInUs, viewItem.usableOutUs], [US, 3 * US]);

    const snapshot = captureFormulaGenerationMaterialSnapshot(db, 'p', batch, captureFormulaSpeechService(), new Date().toISOString());
    const request = { input: { materialSnapshot: snapshot } } as unknown as FormulaGenerationRequest;
    const selection = { slots: [{ slotId: 'slot-1', logicalCode: 'G11', assetId: asset }] } as unknown as FormulaSelection;
    const materials = buildFormulaSchedulingMaterials(db, 'p', request, selection, new Map());
    const file = materials.find(material => material.logicalCode === 'G11')!.files[0]!;
    assert.deepEqual([file.usableInUs, file.usableOutUs], [US, 3 * US], '快照和定声音只取 boundary 内区间');
    const plan = assignFormulaVoice({
      script: { scriptNumber: '1', copyIndex: 1, lines: ['这一行读三秒。'], codes: ['G11'] },
      materials, judgment: null, voiceMode: 'mixed',
    });
    const timeline = arrangeFormulaTime({
      plan, materials, judgment: null, scriptNumber: '1', copyIndex: 1,
      narrations: [{ lineIndex: 0, text: '这一行读三秒。', durationUs: 3 * US, words: [] }],
    });
    const clip = timeline.clips.find(candidate => candidate.assetId === asset)!;
    const boundaryOutUs = 3 * US;
    assert.ok(clip.sourceInUs >= US, `镜头开头不能越过 boundary 起点，实际 ${clip.sourceInUs}`);
    assert.ok(clip.sourceOutUs <= boundaryOutUs, `动作完成 +0.5 秒不能越过 boundary 终点，实际 ${clip.sourceOutUs}`);
    assert.ok(clip.sourceOutUs >= boundaryOutUs - 40_000, '动作完成加余量被夹到 boundary 终点（允许一帧取整）');
  }

  // h) 口播仍按实际原声起止 + 0.2 秒取段；视觉 boundary 只用于纯画面。
  {
    const asset = await video('vo-speech', 5);
    const binding = registerFormulaAssetBinding(db, 'p', batch, { assetId: asset, sourcePath: '素材/VO2_口播_“实际原声”.mp4' });
    const model = modelFor({ kind: 'partial', startFrame: 1, endFrame: 5, startEvidence: ['画面可用'], endEvidence: ['画面结束'], reason: '只作纯画面时的边界' },
      { summary: '对镜头说话', durationUs: 5 * US });
    await analyze(binding.id, model);
    const viewItem = readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === asset)!;
    await saveFormulaMaterialDetails(db, 'p', batch, {
      assetId: asset, voiceOver: { expectedRevision: viewItem.detailsRevision, value: true },
    });
    assert.equal(readFormulaMaterialView(db, 'p', batch).items.find(candidate => candidate.assetId === asset)!.usableInUs, US,
      '口播同样使用自动裁剪范围');

    const words = [
      { text: '实际', startUs: 2_500_000, endUs: 3_000_000 },
      { text: '原声', startUs: 3_000_000, endUs: 4_000_000 },
    ];
    const speechResult = {
      algorithmVersion: 'formula-source-speech/1' as const, executionReady: false as const,
      assetId: asset, contentFingerprint: binding.contentFingerprint, status: 'transcribed' as const, sourceId: 'fixture-source',
      mediaDurationUs: 5 * US, reviewStatus: 'pending' as const, text: '实际原声', words,
      audioStreamIndex: 0 as const, transcriptionIdentity: null,
      cleaned: { text: '实际原声', words, startUs: 2_500_000, endUs: 4_000_000,
        removedHead: [], removedTail: [], removedAll: false },
    };
    const snapshot = captureFormulaGenerationMaterialSnapshot(db, 'p', batch, captureFormulaSpeechService(), new Date().toISOString());
    const request = { input: { materialSnapshot: snapshot } } as unknown as FormulaGenerationRequest;
    const selection = { slots: [{ slotId: 'slot-vo', logicalCode: 'VO2', assetId: asset }] } as unknown as FormulaSelection;
    const speech = new Map([[asset, { stageId: 'speech-stage', result: speechResult }]]);
    const materials = buildFormulaSchedulingMaterials(db, 'p', request, selection, speech);
    const file = materials.find(material => material.logicalCode === 'VO2')!.files[0]!;
    assert.deepEqual([file.usableInUs, file.usableOutUs], [2_300_000, 4_000_000],
      '口播按实际原声起止前后各 0.2 秒取段，原声不得越过自动边界');
    const plan = assignFormulaVoice({
      script: { scriptNumber: '2', copyIndex: 1, lines: ['实际原声'], codes: ['VO2'] },
      materials, judgment: null, voiceMode: 'mixed',
    });
    const timeline = arrangeFormulaTime({
      plan, materials, judgment: null, scriptNumber: '2', copyIndex: 1,
      narrations: [],
    });
    const voClip = timeline.clips.find(candidate => candidate.kind === 'vo')!;
    const voSound = timeline.sounds.find(candidate => candidate.kind === 'source')!;
    assert.ok(Math.abs(voClip.sourceInUs - 2_300_000) <= 40_000, `口播开头按原声前 0.2 秒，实际 ${voClip.sourceInUs}`);
    assert.ok(Math.abs(voSound.sourceOutUs - 4_000_000) <= 40_000, `口播原声结尾按原声后 0.2 秒，实际 ${voSound.sourceOutUs}`);

    // 口播作为纯画面（统一配音/静音）时才使用视觉边界。
    const pictureOnly = buildFormulaSchedulingMaterials(db, 'p', request, selection, new Map());
    const pictureFile = pictureOnly.find(material => material.logicalCode === 'VO2')!.files[0]!;
    assert.deepEqual([pictureFile.usableInUs, pictureFile.usableOutUs], [1_000_000, 4_000_000],
      '口播纯画面也使用相同自动边界');
  }

  console.log('effective boundary: entire/continuous/occlusion/discrete/incomplete/manual/scheduling/speech passed');
} finally {
  db.close();
  const lifecycle = (globalThis as typeof globalThis & {
    __liveMixcutProcessLifecycle?: { databases: Map<string, Database.Database> };
  }).__liveMixcutProcessLifecycle;
  for (const database of lifecycle?.databases.values() ?? []) {
    try { database.close(); } catch { /* 已关闭 */ }
  }
  lifecycle?.databases.clear();
  fs.rmSync(root, { recursive: true, force: true });
}
