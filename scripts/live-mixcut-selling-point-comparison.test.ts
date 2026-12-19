// 工单 04：版本化、确定性的卖点画面对照读模型（viral-selling-point-comparison/1）与写稿依据。
// 全部使用隔离临时数据根、真实 SQLite、合成短视频与固定响应；不调用真实收费模型、不碰生产库。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-comparison-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;
delete process.env.FINAL_EDIT_ALIGNMENT_MODEL;

const db = new Database(path.join(root, 'workbench.db'));

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','对照');");
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { seedLiveMixcutProjects } = await import('./live-mixcut-test-helpers.ts');
  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  assert.equal((await checkBatchProductionReadiness(options)).available, true);

  const comparisonModule = await import('../lib/live-mixcut/viral/selling-point-comparison.ts');
  const evidenceModule = await import('../lib/live-mixcut/formula/material-selling-point-evidence.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding, setFormulaMaterialDisabled } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { saveFormulaMaterialAnalysis } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { saveFormulaMaterialSellingPointEvidence } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
  const { saveFormulaAssetRanges } = await import('../lib/live-mixcut/formula/asset-ranges.ts');
  const { saveFormulaMaterialDetails } = await import('../lib/live-mixcut/formula/material-details.ts');
  const { readFormulaSelectionRules, saveFormulaSelectionRules } = await import('../lib/live-mixcut/formula/selection-rules.ts');
  const { getFormulaCollection } = await import('../lib/live-mixcut/formula/collection-store.ts');
  const { formulaLineManualChoices } = await import('../lib/live-mixcut/formula/line-matching.ts');
  const { VIDEO_BOUNDARY_ANALYSIS_METHOD } = await import('../lib/media-core/adapters/video-analysis.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');

  // ---------------------------------------------------------------------------
  // 夹具：合成短视频、素材绑定、画面分析、02 摘要库与 03 定向证据
  // ---------------------------------------------------------------------------
  const assetCache = new Map<string, string>();
  let colorSeed = 0x203040;
  async function asset(tag: string): Promise<string> {
    const cached = assetCache.get(tag);
    if (cached) return cached;
    const file = path.join(root, `vid-${tag}.mp4`);
    const color = (0x203040 + colorSeed * 0x1d47) & 0xffffff;
    colorSeed += 1;
    await runFfmpeg(['-f', 'lavfi', '-i', `color=0x${color.toString(16).padStart(6, '0')}:s=64x64:r=24:d=3`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
    const id = await registerManagedCopy(db, 'p', { sourcePath: file });
    assetCache.set(tag, id);
    return id;
  }
  let batchSerial = 0;
  function newBatch(label: string): string {
    batchSerial += 1;
    return createBatchProduction(db, 'p', `${label}-${batchSerial}`, undefined, { planningMode: 'formula' });
  }
  function bind(batchId: string, assetId: string, code: string, platform = '全平台', desc = '床头置物演示') {
    return registerFormulaAssetBinding(db, 'p', batchId, {
      assetId, sourcePath: `素材/${code}_产品卖点展示_床头置物_${platform}_单人出镜_${desc}.mp4`,
    });
  }

  function analysisOf(description: string) {
    return {
      method: VIDEO_BOUNDARY_ANALYSIS_METHOD, durationUs: 3_000_000, summary: description,
      sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [],
      usableRanges: [{ startUs: 600_000, endUs: 2_500_000, qualityScore: 0.9 }],
      scenes: [{ startUs: 0, endUs: 3_000_000, description, labels: [], qualityScore: 0.9 }],
      folders: [],
    };
  }
  type Binding = ReturnType<typeof bind>;
  function saveAnalysisFor(binding: Binding, description = '合成画面'): void {
    saveFormulaMaterialAnalysis(db, 'p', {
      contentFingerprint: binding.contentFingerprint, analysis: analysisOf(description),
      provider: { id: 'fixture-vision', name: '假画面', model: 'fixture-vision/1' },
    });
  }
  const FRAME_TIMES_US = [0, 300_000, 600_000, 900_000, 1_200_000, 1_500_000, 1_800_000, 2_100_000, 2_400_000, 2_700_000];
  const FRAMES = FRAME_TIMES_US.map((timeUs, index) => ({ index: index + 1, timeUs }));

  function rawSupported(requirementId: string, over: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      requirementId, status: 'supported', seen: true, evidenceFrames: [3], subject: null, part: null,
      direction: null, observedAction: null, result: null, reason: '画面证据清楚', uncertainReasons: [],
      ...over,
    };
  }
  function normalizeEvidence(summary: Record<string, unknown>, libraryId: string, revision: number,
    rawList: unknown[]) {
    const context = evidenceModule.buildSellingPointVisionContext({ libraryId, libraryRevision: revision, summary: summary as never });
    const request = evidenceModule.sellingPointVisionRequest(context, {
      id: 'fixture-vision', model: 'fixture-vision/1',
      imageCapacity: { maxImages: 10, maxEncodedBytes: 20 * 1024 * 1024 },
    });
    return evidenceModule.normalizeSellingPointVisionEvidence(rawList, { request, frames: FRAMES });
  }
  function saveEntry(binding: Binding, entry: unknown): void {
    saveFormulaMaterialSellingPointEvidence(db, 'p', {
      contentFingerprint: binding.contentFingerprint,
      set: { version: 'material-selling-point-evidence-set/1', entries: [entry as never] },
    });
  }
  function saveEvidence(binding: Binding, summary: Record<string, unknown>, libraryId: string, revision: number,
    rawList: unknown[]): void {
    saveEntry(binding, normalizeEvidence(summary, libraryId, revision, rawList));
  }

  interface FactDef {
    id: string; title: string; factText: string; detail?: string; evidence?: string;
    limits?: unknown[]; checked?: boolean;
  }
  interface RequirementDef { id: string; text: string; factIds: string[] }
  interface ThemeDef {
    id: string; title: string; detail: string; kind: 'core' | 'info_only'; factIds: string[];
    visibleRequirements?: RequirementDef[];
  }
  let libraryRevision = 0;
  function makeLibrary(input: {
    facts: FactDef[]; themes: ThemeDef[]; productSummary?: string;
  }): { libraryId: string; revision: number; summary: Record<string, unknown> } {
    libraryRevision += 1;
    const revision = libraryRevision;
    const libraryId = `lib-cmp-${revision}`;
    const now = new Date().toISOString();
    const summary = {
      version: 'viral-selling-point-summary/1',
      productSummary: input.productSummary ?? '这款床把床头软包、置物与木质框架做在一起。',
      generatedAt: now,
      model: { id: 'summary-model', name: '归纳模型', model: 'summary/1' },
      themes: input.themes.map((theme, ordinal) => ({
        id: theme.id, ordinal, title: theme.title, detail: theme.detail, kind: theme.kind,
        factIds: theme.factIds,
        visibleRequirements: (theme.visibleRequirements ?? []).map(requirement => ({
          id: requirement.id, text: requirement.text, factIds: requirement.factIds,
        })),
      })),
    };
    const report = {
      sourceFingerprint: 'fixture-detail',
      pages: [{ pageIndex: 0, filename: '详情.jpg', width: 1200, height: 2000, tileCount: 1,
        productName: '云朵床', category: '家具', subCategory: '床', brand: '测试' }],
      pointMeta: Object.fromEntries(input.facts.map((fact, index) => [fact.id, {
        pageIndexes: [0], evidenceRefs: [{ pageIndex: 0, tileRef: `tile_${index + 1}` }],
        riskLevel: 'low', evidenceGate: 'passed',
      }])),
      summary,
    };
    db.prepare(`INSERT INTO live_mixcut_viral_selling_point_libraries
      (id,projectId,revision,sourceFingerprint,modelJson,status,reportJson,createdAt)
      VALUES (?,?,?,?,?,?,?,?)`).run(libraryId, 'p', revision, 'fixture-detail',
      JSON.stringify({ id: 'sp-model', name: '卖点模型', model: 'sp/1' }), 'ready', JSON.stringify(report), now);
    const insertPoint = db.prepare(`INSERT INTO live_mixcut_viral_selling_points
      (id,libraryId,ordinal,title,factText,detail,evidence,limitsJson,checked,createdAt)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    input.facts.forEach((fact, ordinal) => {
      insertPoint.run(fact.id, libraryId, ordinal, fact.title, fact.factText, fact.detail ?? fact.factText,
        fact.evidence ?? `详情页原文：${fact.factText}`, JSON.stringify(fact.limits ?? []),
        fact.checked === false ? 0 : 1, now);
    });
    return { libraryId, revision, summary };
  }
  function readComparison(batchId: string, libraryId: string | null, platform: string | null = null) {
    return comparisonModule.readViralSellingPointComparisonView(db, 'p', batchId, {
      libraryId, platform: platform as never,
    });
  }
  // ===========================================================================
  // 1. 三个验收样例：M84 放入可用 / M85 取走反向 / 静态特写不足；持久化 supported 也要重核
  // ===========================================================================
  {
    const library = makeLibrary({
      facts: [{ id: 'f-bed', title: '床头置物', factText: '床头置物板可放绘本' }],
      themes: [{
        id: 'th-bed', title: '床头能置物', detail: '手从床头放入或取走小物，拍清所用位置', kind: 'core',
        factIds: ['f-bed'],
        visibleRequirements: [{
          id: 'req-put', text: '手从床头置物处放入绘本，拍清放入动作和所用位置', factIds: ['f-bed'],
        }],
      }],
    });

    // 1a. M84 放入绘本：可用候选，状态 matched 有镜头。
    const batchPut = newBatch('M84放入');
    const m84 = bind(batchPut, await asset('m84'), 'M84');
    saveAnalysisFor(m84, '床头置物槽，手放入绘本');
    saveEvidence(m84, library.summary, library.libraryId, library.revision, [rawSupported('req-put', {
      evidenceFrames: [3, 4], subject: '绘本', part: '床头置物处', direction: '放入',
      observedAction: '手把绘本放入床头置物槽', result: '绘本放好', reason: '图3-4 手将绘本放入床头置物槽',
    })]);
    const putView = readComparison(batchPut, library.libraryId);
    assert.equal(putView.version, 'viral-selling-point-comparison/1');
    assert.equal(putView.mode, 'targeted');
    assert.equal(putView.status, 'complete');
    const putTheme = putView.themes[0]!;
    assert.equal(putTheme.status, 'matched');
    assert.equal(putTheme.statusLabel, '有镜头');
    assert.equal(putTheme.requirements[0]!.status, 'matched');
    assert.equal(putTheme.requirements[0]!.statusLabel, '已命中');
    assert.equal(putView.counts.themes.visible, 1);
    assert.equal(putView.counts.themes.matched, 1);
    assert.equal(putView.counts.themes.missing, 0);
    assert.equal(putView.counts.requirements.total, 1);
    assert.equal(putView.counts.requirements.visible, 1);
    assert.equal(putView.counts.requirements.matched, 1);
    assert.equal(putView.counts.materials.eligible, 1);
    assert.equal(putView.counts.materials.distinctCandidateMaterials, 1);
    assert.equal(putView.candidates.length, 1);
    const c84 = putView.candidates[0]!;
    assert.equal(c84.accepted, true);
    assert.equal(c84.outcome, 'candidate');
    assert.equal(c84.libraryId, library.libraryId);
    assert.equal(c84.libraryRevision, library.revision);
    assert.equal(c84.themeId, 'th-bed');
    assert.equal(c84.requirementId, 'req-put');
    assert.deepEqual(c84.factIds, ['f-bed']);
    assert.deepEqual(c84.requirementFactIds, ['f-bed']);
    assert.equal(c84.material.assetId, m84.assetId);
    assert.equal(c84.material.contentFingerprint, m84.contentFingerprint);
    assert.equal(c84.material.logicalCode, 'M84');
    assert.equal(c84.material.bindingId, m84.id);
    assert.equal(c84.material.available, true);
    assert.ok(c84.material.sourcePath.length >= 0);
    assert.equal(c84.material.sourceHealth, 'healthy');
    assert.equal(c84.material.usableInUs, 600_000);
    assert.equal(c84.material.usableOutUs, 2_500_000);
    assert.deepEqual(c84.evidenceFrames, [3, 4]);
    assert.deepEqual(c84.evidenceTimesUs, [600_000, 900_000]);
    assert.equal(c84.evidenceFrames[0], 3, '图号保持 1-based');
    assert.equal(c84.subject, '绘本');
    assert.equal(c84.part, '床头置物处');
    assert.equal(c84.direction, '放入');
    assert.equal(c84.observedAction, '手把绘本放入床头置物槽');
    assert.ok(c84.supportReasons.some(reason => reason.includes('放进') || reason.includes('放入')));
    assert.deepEqual(c84.opposeReasons, []);

    // 1b. M85 取走绘本：对「放入」要求是反方向，只能是待核对、不能成为候选。
    const batchTake = newBatch('M85取走');
    const m85 = bind(batchTake, await asset('m85'), 'M85');
    saveAnalysisFor(m85, '床头取走绘本');
    saveEvidence(m85, library.summary, library.libraryId, library.revision, [rawSupported('req-put', {
      evidenceFrames: [3], subject: '绘本', part: '床头置物处', direction: '取出',
      observedAction: '手从床头置物处取走绘本', result: '绘本被取走', reason: '图3 手从床头取走绘本',
    })]);
    const takeView = readComparison(batchTake, library.libraryId);
    assert.equal(takeView.status, 'complete');
    assert.equal(takeView.themes[0]!.status, 'uncertain');
    assert.equal(takeView.themes[0]!.statusLabel, '待确认');
    assert.equal(takeView.themes[0]!.requirements[0]!.status, 'uncertain');
    assert.equal(takeView.candidates.length, 0, '反向动作不能成为候选');
    assert.equal(takeView.counts.themes.matched, 0);
    assert.equal(takeView.counts.themes.uncertain, 1);
    assert.equal(takeView.counts.themes.missing, 0);
    assert.equal(takeView.counts.materials.distinctCandidateMaterials, 0);
    const takeReview = takeView.themes[0]!.requirements[0]!.reviewCandidates[0]!;
    assert.equal(takeReview.accepted, false);
    assert.equal(takeReview.outcome, 'review');
    assert.ok(takeReview.reasons.some(reason => reason.includes('相反') || reason.includes('反向')));
    assert.equal(takeReview.observedAction, '手从床头置物处取走绘本');
    assert.equal(takeView.themes[0]!.requirements[0]!.reviewCount, 1);

    // 1c. 即使持久化证据被写成 supported，对照也必须重新核验方向，不能仅凭状态当已验证。
    const batchForged = newBatch('持久化supported反向');
    const forged = bind(batchForged, await asset('forged'), 'M86');
    saveAnalysisFor(forged, '画面声称支持但实际是取走');
    const forgedEntry = normalizeEvidence(library.summary, library.libraryId, library.revision, [rawSupported('req-put', {
      evidenceFrames: [3], subject: '绘本', part: '床头置物处', direction: '取出',
      observedAction: '手从床头置物处取走绘本', result: '绘本被取走', reason: '图3 手从床头取走绘本',
    })]);
    const forgedRequirement = forgedEntry.requirements[0]!;
    forgedRequirement.status = 'supported';
    forgedRequirement.seen = true;
    forgedRequirement.reason = '模型错误地标为支持';
    forgedRequirement.uncertainReasons = [];
    saveEntry(forged, forgedEntry);
    const forgedView = readComparison(batchForged, library.libraryId);
    assert.equal(forgedView.candidates.length, 0, '持久化 supported + 反向动作仍不能成为候选');
    assert.equal(forgedView.themes[0]!.status, 'uncertain');
    assert.ok(forgedView.themes[0]!.requirements[0]!.reviewCandidates[0]!.reasons
      .some(reason => reason.includes('相反') || reason.includes('方向')));

    // 1d. 只有床头置物静态特写：证据不足/静态不足，不能声称拍到「放入」动作。
    const batchStatic = newBatch('静态置物');
    const m83 = bind(batchStatic, await asset('m83'), 'M83');
    saveAnalysisFor(m83, '床头置物静态特写');
    saveEvidence(m83, library.summary, library.libraryId, library.revision, [rawSupported('req-put', {
      evidenceFrames: [3], subject: '绘本', part: '床头置物处', direction: null,
      observedAction: '床头置物位置静态特写，绘本已摆放在床头', result: '静态展示',
      reason: '只看到床头置物位置和摆放的绘本，没有拍到放入动作',
    })]);
    const staticView = readComparison(batchStatic, library.libraryId);
    assert.equal(staticView.candidates.length, 0);
    assert.equal(staticView.themes[0]!.status, 'uncertain');
    const staticReview = staticView.themes[0]!.requirements[0]!.reviewCandidates[0]!;
    assert.equal(staticReview.outcome, 'review');
    assert.ok(staticReview.reasons.some(reason => reason.includes('静态画面不能证明') || reason.includes('方向不明')));
    assert.equal(staticReview.evidenceFrames[0], 3);
    assert.equal(staticReview.evidenceTimesUs[0], 600_000);

    // 1e. 非方向性操作/测试要求：静态展示不能充当「按压/回弹测试」；轻抚也不能替代按压。
    const testLibrary = makeLibrary({
      facts: [{ id: 'f-soft', title: '加高软包', factText: '床头软包加高，按压可回弹' }],
      themes: [{
        id: 'th-soft', title: '软包回弹', detail: '按压软包后松手看回弹', kind: 'core', factIds: ['f-soft'],
        visibleRequirements: [{ id: 'req-press', text: '手按压软包后松手，展示回弹测试过程', factIds: ['f-soft'] }],
      }],
    });
    const batchPressStatic = newBatch('静态测试');
    const m81 = bind(batchPressStatic, await asset('m81'), 'M81');
    saveAnalysisFor(m81, '产品静态展示');
    saveEvidence(m81, testLibrary.summary, testLibrary.libraryId, testLibrary.revision, [rawSupported('req-press', {
      evidenceFrames: [3], subject: '床头软包', part: '软包表面', observedAction: '产品静态展示，床头软包外观',
      result: '静态外观', reason: '产品静置于床头，仅展示外观',
    })]);
    const pressStaticView = readComparison(batchPressStatic, testLibrary.libraryId);
    assert.equal(pressStaticView.candidates.length, 0);
    assert.equal(pressStaticView.themes[0]!.status, 'uncertain');
    assert.ok(pressStaticView.themes[0]!.requirements[0]!.reviewCandidates[0]!.reasons
      .some(reason => reason.includes('静态画面不能证明')));

    const batchStroke = newBatch('轻抚替代按压');
    const m80 = bind(batchStroke, await asset('m80'), 'M80');
    saveAnalysisFor(m80, '手轻抚软包');
    saveEvidence(m80, testLibrary.summary, testLibrary.libraryId, testLibrary.revision, [rawSupported('req-press', {
      evidenceFrames: [3], subject: '床头软包', part: '软包表面', direction: '轻抚',
      observedAction: '手轻抚软包表面', result: '表面平整', reason: '图3 手指轻抚软包表面',
    })]);
    const strokeView = readComparison(batchStroke, testLibrary.libraryId);
    assert.equal(strokeView.candidates.length, 0, '轻抚不能替代按压/回弹测试');
    assert.equal(strokeView.themes[0]!.status, 'uncertain');
    assert.ok(strokeView.themes[0]!.requirements[0]!.reviewCandidates[0]!.reasons
      .some(reason => reason.includes('未显示对应动作') || reason.includes('操作或测试')));
  }

  // ===========================================================================
  // 2. 六个状态、仅资料不入分母、部分匹配/缺镜、待确认优先、计数与范围口径
  // ===========================================================================
  {
    const library = makeLibrary({
      facts: [
        { id: 'f-core', title: '加高软包', factText: '床头软包加高承托肩颈' },
        { id: 'f-info', title: '质保与检测', factText: '通过 SGS 检测，质保 3 年' },
        { id: 'f-fabric', title: '可拆洗面料', factText: '布套可拆洗' },
      ],
      themes: [
        {
          id: 'th-core', title: '加高软包承托', detail: '靠背加高，坐靠承托肩颈', kind: 'core', factIds: ['f-core'],
          visibleRequirements: [
            { id: 'req-lean', text: '人物向后靠，侧面看肩颈接触位置', factIds: ['f-core'] },
            { id: 'req-press', text: '手按压软包后松手看回弹', factIds: ['f-core'] },
          ],
        },
        { id: 'th-info', title: '质保和检测依据', detail: '写稿核对质保对象和检测范围', kind: 'info_only', factIds: ['f-info'] },
        {
          id: 'th-fabric', title: '布套可拆洗', detail: '拆下布套清洗', kind: 'core', factIds: ['f-fabric'],
          visibleRequirements: [{ id: 'req-remove', text: '手把布套从坐垫上拆下来', factIds: ['f-fabric'] }],
        },
      ],
    });
    const batch = newBatch('状态口径');
    const m1 = bind(batch, await asset('state-1'), 'M1');
    saveAnalysisFor(m1, '靠背与面料');
    saveEvidence(m1, library.summary, library.libraryId, library.revision, [
      rawSupported('req-lean', { evidenceFrames: [3], subject: '人物肩颈', part: '软包靠背', observedAction: '人物向后靠，侧脸贴近靠背', result: '肩颈靠住靠背', reason: '图3 人物向后靠，肩颈接触软包靠背' }),
      { requirementId: 'req-press', status: 'unsupported', seen: false, evidenceFrames: [], subject: null, part: null,
        direction: null, observedAction: null, result: null, reason: '画面未看到按压软包的动作', uncertainReasons: [] },
      rawSupported('req-remove', { evidenceFrames: [3], subject: '布套', part: '坐垫布套', observedAction: '手把布套从坐垫上拆下来', result: '布套被拆下', reason: '图3 手拆下布套' }),
    ]);
    const view = readComparison(batch, library.libraryId);
    assert.equal(view.status, 'complete');
    assert.equal(view.themes.length, 3);
    // 主主题 req-lean 命中、req-press 明确未看到但无冲突疑点→部分匹配。
    // （review/不确定证据才优先待确认；明确「未看到」的 rejected 不污染已命中要求。）
    assert.equal(view.themes[0]!.status, 'partial');
    assert.equal(view.themes[0]!.statusLabel, '部分匹配');
    assert.deepEqual(view.themes[0]!.matchedRequirementIds, ['req-lean']);
    assert.deepEqual(view.themes[0]!.missingRequirementIds, ['req-press']);
    assert.equal(view.themes[0]!.requirements[0]!.status, 'matched');
    assert.equal(view.themes[0]!.requirements[1]!.status, 'missing');
    assert.equal(view.themes[0]!.requirements[1]!.rejected.length, 1);
    assert.ok(view.themes[0]!.requirements[1]!.rejected[0]!.reasons.some(reason => reason.includes('未看到')));

    assert.equal(view.themes[1]!.status, 'info_only');
    assert.equal(view.themes[1]!.statusLabel, '仅资料');
    assert.deepEqual(view.themes[1]!.requirements, []);
    assert.equal(view.themes[2]!.status, 'matched', '布套拆下命中');

    assert.equal(view.counts.themes.total, 3);
    assert.equal(view.counts.themes.visible, 2, '仅资料主题不计入覆盖率分母');
    assert.equal(view.counts.themes.partial, 1);
    assert.equal(view.counts.themes.matched, 1);
    assert.equal(view.counts.themes.infoOnly, 1);
    assert.equal(view.counts.themes.missing, 0);
    assert.equal(view.counts.themes.pending, 0);
    assert.equal(view.counts.requirements.total, 3);
    assert.equal(view.counts.requirements.visible, 3);
    assert.equal(view.counts.requirements.matched, 2);
    assert.equal(view.counts.requirements.missing, 1);
    assert.equal(view.counts.requirements.uncertain, 0);
    assert.equal(view.counts.materials.eligible, 1);
    assert.equal(view.counts.materials.distinctCandidateMaterials, 1, '同一素材支持两条要求只计 1 条候选素材');
    assert.equal(view.counts.materials.requirementCandidateCount, 2, '按要求×素材计 2 条候选');
    assert.equal(view.candidates.length, 2);
    assert.equal(view.candidateMaterials.length, 1);
    assert.deepEqual(view.candidateMaterials[0]!.requirementIds.sort(), ['req-lean', 'req-remove']);
    assert.equal(view.themes[0]!.candidateMaterialCount, 1);
    assert.equal(view.themes[2]!.candidateMaterialCount, 1);
    assert.equal(view.scope.totalThemes, 3);
    assert.equal(view.scope.visibleThemes, 2);
    assert.equal(view.scope.infoOnlyThemes, 1);
    assert.equal(view.scope.totalRequirements, 3);
    assert.equal(view.scope.visibleRequirements, 3);
    assert.match(view.scope.scopeNote, /仅资料/);
    assert.match(view.scope.scopeNote, /计入覆盖率分母/);
    assert.match(view.scope.scopeNote, /素材身份去重/);

    // 全部要求命中 → matched（有镜头）；仅资料仍不计分母。
    const batch2 = newBatch('全部命中');
    const full = bind(batch2, await asset('state-full'), 'M2');
    saveAnalysisFor(full, '靠背、按压与拆洗');
    saveEvidence(full, library.summary, library.libraryId, library.revision, [
      rawSupported('req-lean', { evidenceFrames: [3], subject: '人物肩颈', part: '软包靠背', observedAction: '人物向后靠，肩颈靠住靠背', result: '肩颈被承托', reason: '图3 肩颈接触靠背' }),
      rawSupported('req-press', { evidenceFrames: [4], subject: '手', part: '软包表面', direction: '按压', observedAction: '手按压软包后松手回弹', result: '软包回弹', reason: '图4 手按压后松手回弹' }),
      rawSupported('req-remove', { evidenceFrames: [5], subject: '布套', part: '坐垫布套', observedAction: '手把布套从坐垫上拆下来', result: '布套被拆下', reason: '图5 手拆下布套' }),
    ]);
    const fullView = readComparison(batch2, library.libraryId);
    assert.equal(fullView.themes[0]!.status, 'matched');
    assert.equal(fullView.themes[2]!.status, 'matched');
    assert.equal(fullView.counts.themes.matched, 2);
    assert.equal(fullView.counts.themes.visible, 2);
    assert.equal(fullView.counts.themes.infoOnly, 1);
    assert.equal(fullView.counts.materials.distinctCandidateMaterials, 1);
    assert.equal(fullView.counts.materials.requirementCandidateCount, 3);

    // 全部明确未看到（无冲突）→ 缺镜；不能因为仅资料主题而算入缺镜分母。
    const missingLib = makeLibrary({
      facts: [{ id: 'f-miss', title: '床底清洁', factText: '床底留空方便清洁' }, { id: 'f-miss-info', title: '资料', factText: '质保资料' }],
      themes: [
        { id: 'th-miss', title: '床下留空', detail: '清洁工具进入床底', kind: 'core', factIds: ['f-miss'],
          visibleRequirements: [{ id: 'req-clean', text: '清洁工具实际伸入床底清扫', factIds: ['f-miss'] }] },
        { id: 'th-miss-info', title: '质保', detail: '资料', kind: 'info_only', factIds: ['f-miss-info'] },
      ],
    });
    const batchMiss = newBatch('缺镜');
    const miss = bind(batchMiss, await asset('state-miss'), 'M3');
    saveAnalysisFor(miss, '床底留空但没清洁');
    saveEvidence(miss, missingLib.summary, missingLib.libraryId, missingLib.revision, [
      { requirementId: 'req-clean', status: 'unsupported', seen: false, evidenceFrames: [], subject: null, part: null,
        direction: null, observedAction: null, result: null, reason: '画面未见清洁工具进入床底', uncertainReasons: [] },
    ]);
    const missView = readComparison(batchMiss, missingLib.libraryId);
    assert.equal(missView.themes[0]!.status, 'missing');
    assert.equal(missView.themes[0]!.statusLabel, '缺镜');
    assert.equal(missView.themes[1]!.status, 'info_only');
    assert.equal(missView.counts.themes.visible, 1);
    assert.equal(missView.counts.themes.missing, 1);
    assert.equal(missView.counts.themes.infoOnly, 1);
    assert.equal(missView.counts.requirements.missing, 1);
    assert.equal(missView.counts.themes.pending, 0);

    // 待确认优先：同一主题一项命中、另一项存在疑点 → 整个主题 uncertain（不是 partial）。
    const batchUncertain = newBatch('冲突优先');
    const noisy = bind(batchUncertain, await asset('state-uncertain'), 'M4');
    saveAnalysisFor(noisy, '肩颈靠背但按压证据有遮挡');
    saveEvidence(noisy, library.summary, library.libraryId, library.revision, [
      rawSupported('req-lean', { evidenceFrames: [3], subject: '人物肩颈', part: '软包靠背', observedAction: '人物向后靠，肩颈靠住靠背', result: '肩颈被承托', reason: '图3 肩颈接触靠背' }),
      rawSupported('req-press', { evidenceFrames: [4], subject: '手', part: '软包表面', direction: '按压', observedAction: '手按压软包', result: '看不清回弹', reason: '图4 手部遮挡，看不清回弹', uncertainReasons: ['手部遮挡'] }),
      rawSupported('req-remove', { evidenceFrames: [5], subject: '布套', part: '坐垫布套', observedAction: '手把布套从坐垫上拆下来', result: '布套被拆下', reason: '图5 手拆下布套' }),
    ]);
    const uncertainView = readComparison(batchUncertain, library.libraryId);
    assert.equal(uncertainView.themes[0]!.requirements[0]!.status, 'matched');
    assert.equal(uncertainView.themes[0]!.requirements[1]!.status, 'uncertain');
    assert.equal(uncertainView.themes[0]!.status, 'uncertain', '任一要求有疑点 → 待确认优先于部分匹配');
    assert.equal(uncertainView.candidates.filter(item => item.themeId === 'th-core').length, 1);
    assert.equal(uncertainView.themes[0]!.candidates.length, 1);
    assert.ok(uncertainView.themes[0]!.reviewCandidates[0]!.reasons.some(reason => reason.includes('遮挡')));
  }

  // ===========================================================================
  // 3. 部件/景别/主体不符：茶几抽屉≠地柜抽屉、木腿特写≠整体搭配；落选/待核对原因可回看
  // ===========================================================================
  {
    const drawerLibrary = makeLibrary({
      facts: [{ id: 'f-drawer', title: '地柜抽屉', factText: '地柜带抽屉可收纳' }],
      themes: [{
        id: 'th-drawer', title: '地柜抽屉收纳', detail: '拉开地柜抽屉展示内部收纳', kind: 'core',
        factIds: ['f-drawer'],
        visibleRequirements: [{ id: 'req-drawer', text: '手拉开地柜抽屉，展示抽屉内部收纳空间', factIds: ['f-drawer'] }],
      }],
    });
    const batchDrawer = newBatch('茶几抽屉');
    const tea = bind(batchDrawer, await asset('drawer'), 'M10');
    saveAnalysisFor(tea, '拉开茶几抽屉');
    saveEvidence(tea, drawerLibrary.summary, drawerLibrary.libraryId, drawerLibrary.revision, [rawSupported('req-drawer', {
      evidenceFrames: [3], subject: '茶几', part: '茶几抽屉', direction: '拉开', observedAction: '手拉开茶几抽屉',
      result: '茶几抽屉打开', reason: '图3 手拉开茶几抽屉',
    })]);
    const drawerView = readComparison(batchDrawer, drawerLibrary.libraryId);
    assert.equal(drawerView.candidates.length, 0, '茶几抽屉不能当地柜抽屉');
    assert.equal(drawerView.themes[0]!.status, 'uncertain');
    const drawerReview = drawerView.themes[0]!.requirements[0]!.reviewCandidates[0]!;
    assert.equal(drawerReview.accepted, false);
    assert.equal(drawerReview.outcome, 'review');
    assert.ok(drawerReview.reasons.some(reason => reason.includes('部件不符') && reason.includes('茶几')));
    assert.equal(drawerView.themes[0]!.rejected.length, 0);

    const wholeLibrary = makeLibrary({
      facts: [{ id: 'f-whole', title: '整体搭配', factText: '床头整体搭配展示' }],
      themes: [{
        id: 'th-whole', title: '床头整体搭配', detail: '全景展示床头与卧室整体效果', kind: 'core',
        factIds: ['f-whole'],
        visibleRequirements: [{ id: 'req-whole', text: '全景展示床头整体搭配与整体外观', factIds: ['f-whole'] }],
      }],
    });
    const batchWhole = newBatch('木腿特写');
    const leg = bind(batchWhole, await asset('leg'), 'M11');
    saveAnalysisFor(leg, '木腿特写');
    saveEvidence(leg, wholeLibrary.summary, wholeLibrary.libraryId, wholeLibrary.revision, [rawSupported('req-whole', {
      evidenceFrames: [3], subject: '床腿', part: '木腿', observedAction: '木腿特写，仅拍到床腿局部',
      result: '局部特写', reason: '画面只有木腿局部特写',
    })]);
    const wholeView = readComparison(batchWhole, wholeLibrary.libraryId);
    assert.equal(wholeView.candidates.length, 0, '木腿特写不能当整体搭配');
    assert.equal(wholeView.themes[0]!.status, 'uncertain');
    assert.ok(wholeView.themes[0]!.requirements[0]!.reviewCandidates[0]!.reasons
      .some(reason => reason.includes('景别/主体不符') && reason.includes('局部特写')));

    // 只有证据图号上的原片时间不在当前有效片段内时：按落选处理（不当候选，也不谎称无该功能）。
    const rangeLibrary = makeLibrary({
      facts: [{ id: 'f-range', title: '床头置物', factText: '床头置物板可放绘本' }],
      themes: [{
        id: 'th-range', title: '床头能置物', detail: '放入绘本', kind: 'core', factIds: ['f-range'],
        visibleRequirements: [{ id: 'req-range', text: '手从床头置物处放入绘本', factIds: ['f-range'] }],
      }],
    });
    const batchRange = newBatch('证据越界');
    const out = bind(batchRange, await asset('range-out'), 'M12');
    saveAnalysisFor(out, '床头放入绘本');
    saveEvidence(out, rangeLibrary.summary, rangeLibrary.libraryId, rangeLibrary.revision, [rawSupported('req-range', {
      evidenceFrames: [1], subject: '绘本', part: '床头置物处', direction: '放入',
      observedAction: '手把绘本放入床头置物槽', result: '绘本放好', reason: '图1 放入绘本',
    })]);
    const rangeView = readComparison(batchRange, rangeLibrary.libraryId);
    assert.equal(rangeView.status, 'complete');
    assert.equal(rangeView.candidates.length, 0, '图 1 时间 0s 不在有效片段 0.6–2.5s 内');
    const rangeRejected = rangeView.themes[0]!.requirements[0]!.rejected[0]!;
    assert.equal(rangeRejected.outcome, 'rejected');
    assert.ok(rangeRejected.reasons.some(reason => reason.includes('不在当前有效片段内')));
    assert.equal(rangeView.themes[0]!.status, 'missing');
    assert.equal(rangeView.themes[0]!.reviewCandidates.length, 0);
  }

  // ===========================================================================
  // 4. 待对照（不提前标缺镜）：缺证据、缺分析、进行中、卖点库换版、批次隔离、幂等、无写库
  // ===========================================================================
  {
    const library = makeLibrary({
      facts: [{ id: 'f-p', title: '床头置物', factText: '床头置物板可放绘本' }],
      themes: [{
        id: 'th-p', title: '床头能置物', detail: '放入绘本', kind: 'core', factIds: ['f-p'],
        visibleRequirements: [{ id: 'req-p', text: '手从床头置物处放入绘本，拍清放入动作', factIds: ['f-p'] }],
      }],
    });
    const batch = newBatch('待对照');
    const m1 = bind(batch, await asset('pending-1'), 'M21');
    saveAnalysisFor(m1, '只有通用分析，尚无当前卖点库定向证据');
    // 读取前记录数据库行数：读取不得写库。
    const countRows = () => ({
      comparisons: (db.prepare('SELECT count(*) AS c FROM live_mixcut_viral_comparisons').get() as { c: number }).c,
      analyses: (db.prepare('SELECT count(*) AS c FROM live_mixcut_formula_material_analysis').get() as { c: number }).c,
      libraries: (db.prepare('SELECT count(*) AS c FROM live_mixcut_viral_selling_point_libraries').get() as { c: number }).c,
    });
    const beforeRows = countRows();
    const pending = readComparison(batch, library.libraryId);
    assert.equal(pending.mode, 'targeted');
    assert.equal(pending.status, 'pending');
    assert.equal(pending.themes[0]!.status, 'pending');
    assert.equal(pending.themes[0]!.statusLabel, '待对照');
    assert.equal(pending.themes[0]!.requirements[0]!.status, 'pending');
    assert.equal(pending.themes[0]!.requirements[0]!.statusLabel, '待对照');
    assert.equal(pending.counts.themes.pending, 1);
    assert.equal(pending.counts.themes.visible, 1);
    assert.equal(pending.counts.themes.matched, 0);
    assert.equal(pending.counts.themes.missing, 0, '未完成不得提前标缺镜');
    assert.equal(pending.counts.requirements.pending, 1);
    assert.equal(pending.counts.requirements.missing, 0);
    assert.equal(pending.candidates.length, 0);
    assert.equal(pending.pendingMaterials.length, 1);
    assert.equal(pending.pendingMaterials[0]!.logicalCode, 'M21');
    assert.ok(pending.pendingMaterials[0]!.reasons.some(reason => reason.includes('缺当前卖点库第')));
    assert.ok(pending.pendingReasons.some(reason => reason.includes('缺当前卖点库第')));
    assert.equal(pending.counts.materials.withCurrentEvidence, 0);
    assert.equal(pending.counts.materials.pending, 1);
    assert.deepEqual(countRows(), beforeRows, '确定性读取不写库');
    const pendingAgain = readComparison(batch, library.libraryId);
    assert.deepEqual(pendingAgain, pending, '重复读取确定性完全一致');

    // 补齐当前版本证据 → complete matched，指纹变化。
    saveEvidence(m1, library.summary, library.libraryId, library.revision, [rawSupported('req-p', {
      evidenceFrames: [3], subject: '绘本', part: '床头置物处', direction: '放入',
      observedAction: '手把绘本放入床头置物槽', result: '绘本放好', reason: '图3 放入绘本',
    })]);
    const done = readComparison(batch, library.libraryId);
    assert.equal(done.status, 'complete');
    assert.equal(done.themes[0]!.status, 'matched');
    assert.notEqual(done.comparisonFingerprint, pending.comparisonFingerprint);
    assert.equal(done.materialScopeFingerprint, pending.materialScopeFingerprint,
      '补齐证据不改素材范围指纹，但对照指纹已变化');
    assert.equal(done.candidates.length, 1);

    // 追加一条尚未分析完的可用素材 → 即使 M21 已有证据，也整体回到待对照（不把部分结果当完成）。
    const m2 = bind(batch, await asset('pending-2'), 'M22');
    saveAnalysisFor(m2, '新增素材但尚无定向证据');
    const afterAdd = readComparison(batch, library.libraryId);
    assert.equal(afterAdd.status, 'pending');
    assert.equal(afterAdd.themes[0]!.status, 'pending');
    assert.equal(afterAdd.candidates.length, 0, '未完成时旧候选不能当当前有效候选');
    assert.equal(afterAdd.pendingMaterials.length, 1);
    assert.equal(afterAdd.pendingMaterials[0]!.logicalCode, 'M22');
    // 为 M22 保存“未看到”证据 → 完成；M21 为候选、M22 落选 → 要求 matched。
    saveEvidence(m2, library.summary, library.libraryId, library.revision, [
      { requirementId: 'req-p', status: 'unsupported', seen: false, evidenceFrames: [], subject: null, part: null,
        direction: null, observedAction: null, result: null, reason: '画面未见放入绘本动作', uncertainReasons: [] },
    ]);
    const complete2 = readComparison(batch, library.libraryId);
    assert.equal(complete2.status, 'complete');
    assert.equal(complete2.themes[0]!.status, 'matched');
    assert.equal(complete2.candidates.length, 1);
    assert.equal(complete2.candidates[0]!.material.logicalCode, 'M21');
    assert.equal(complete2.themes[0]!.rejected.length, 1);
    assert.equal(complete2.themes[0]!.rejected[0]!.material.logicalCode, 'M22');
    assert.equal(complete2.counts.materials.eligible, 2);
    assert.equal(complete2.counts.materials.distinctCandidateMaterials, 1);

    // 补看/重分析中：最新编排运行 running 且租约有效 → 回到待对照。
    const collection = getFormulaCollection(db, 'p', batch)!;
    const nowIso = new Date().toISOString();
    db.prepare(`INSERT INTO live_mixcut_formula_material_organize_runs
      (id,collectionId,providerId,providerName,model,promptVersion,inputJson,state,total,succeeded,skipped,errorsJson,message,startedAt,updatedAt)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run('run-running-1', collection.id, 'pv', '假视觉', 'vision/1', 'prompt/1',
      '{}', 'running', 1, 0, 0, '[]', null, nowIso, nowIso);
    const running = readComparison(batch, library.libraryId);
    assert.equal(running.status, 'pending');
    assert.equal(running.analysisRunning, true);
    assert.ok(running.pendingReasons.some(reason => reason.includes('补看或重分析中')));
    assert.equal(running.candidates.length, 0);
    db.prepare("UPDATE live_mixcut_formula_material_organize_runs SET state='completed' WHERE id='run-running-1'").run();
    const afterRun = readComparison(batch, library.libraryId);
    assert.equal(afterRun.status, 'complete');
    assert.equal(afterRun.themes[0]!.status, 'matched');

    // 只换版本与 UUID 时按原片复核旧观察，不改变旧事实或伪造新的视觉请求。
    const reissued = makeLibrary({
      facts: [{ id: 'f-reissued', title: '床头置物', factText: '床头置物板可放绘本' }],
      themes: [{
        id: 'th-reissued', title: '床头能置物', detail: '放入绘本', kind: 'core', factIds: ['f-reissued'],
        visibleRequirements: [{ id: 'req-reissued', text: '手从床头置物处放入绘本，拍清放入动作', factIds: ['f-reissued'] }],
      }],
    });
    const reuse = readComparison(batch, reissued.libraryId);
    assert.equal(reuse.status, 'complete');
    assert.equal(reuse.candidates.length, 1);
    assert.equal(reuse.candidates[0]!.evidenceBindingKey, complete2.candidates[0]!.evidenceBindingKey);
    assert.equal(reuse.candidates[0]!.requirementId, 'req-reissued');
    assert.equal(reuse.candidates[0]!.libraryRevision, reissued.revision);
    // 新版增加画面要求时先待对照，旧版可独立回读。
    const library2 = makeLibrary({
      facts: [{ id: 'f-p2', title: '床头置物', factText: '床头置物板可放绘本' }],
      themes: [{
        id: 'th-p2', title: '床头能置物', detail: '放入绘本', kind: 'core', factIds: ['f-p2'],
        visibleRequirements: [{ id: 'req-p2', text: '手从床头置物处放入绘本，拍清放入动作和放好后的绘本位置', factIds: ['f-p2'] }],
      }],
    });
    const newLibPending = readComparison(batch, library2.libraryId);
    assert.equal(newLibPending.status, 'pending');
    assert.equal(newLibPending.libraryRevision, library2.revision);
    assert.equal(newLibPending.pendingMaterials.length, 2);
    assert.ok(newLibPending.pendingMaterials.every(item => item.reasons.some(reason =>
      reason.includes(`第 ${library2.revision} 版`))));
    const oldLibStill = readComparison(batch, library.libraryId);
    assert.equal(oldLibStill.status, 'complete');
    assert.equal(oldLibStill.themes[0]!.status, 'matched');
    assert.equal(oldLibStill.libraryRevision, library.revision);
    saveEvidence(m1, library2.summary, library2.libraryId, library2.revision, [rawSupported('req-p2', {
      evidenceFrames: [4], subject: '绘本', part: '床头置物处', direction: '放入',
      observedAction: '手把绘本放入床头置物槽', result: '绘本放好', reason: '图4 放入绘本',
    })]);
    saveEvidence(m2, library2.summary, library2.libraryId, library2.revision, [
      { requirementId: 'req-p2', status: 'unsupported', seen: false, evidenceFrames: [], subject: null, part: null,
        direction: null, observedAction: null, result: null, reason: '画面未见放入绘本动作', uncertainReasons: [] },
    ]);
    const newLibDone = readComparison(batch, library2.libraryId);
    assert.equal(newLibDone.status, 'complete');
    assert.equal(newLibDone.candidates[0]!.libraryRevision, library2.revision);
    assert.equal(newLibDone.candidates[0]!.requirementId, 'req-p2');
    assert.equal(readComparison(batch, library.libraryId).candidates[0]!.requirementId, 'req-p');

    // 同任务两个批次隔离：另一个批次只有不同的素材/证据，不能串用本批候选、镜头数或失败。
    const batchB = newBatch('第二批');
    const other = bind(batchB, await asset('pending-other'), 'M23');
    saveAnalysisFor(other, '第二批素材');
    const bPending = readComparison(batchB, library2.libraryId);
    assert.equal(bPending.status, 'pending');
    assert.equal(bPending.pendingMaterials[0]!.logicalCode, 'M23');
    assert.equal(bPending.candidates.length, 0);
    assert.notEqual(bPending.materialScopeFingerprint, newLibDone.materialScopeFingerprint);
    assert.equal(readComparison(batch, library2.libraryId).candidates.length, 1, '第一批不受第二批影响');
    saveEvidence(other, library2.summary, library2.libraryId, library2.revision, [
      { requirementId: 'req-p2', status: 'unsupported', seen: false, evidenceFrames: [], subject: null, part: null,
        direction: null, observedAction: null, result: null, reason: '画面未见放入绘本动作', uncertainReasons: [] },
    ]);
    const bMissing = readComparison(batchB, library2.libraryId);
    assert.equal(bMissing.status, 'complete');
    assert.equal(bMissing.themes[0]!.status, 'missing');
    assert.equal(bMissing.candidates.length, 0);
    assert.equal(readComparison(batch, library2.libraryId).themes[0]!.status, 'matched', '同任务两批互不影响');
  }

  // ===========================================================================
  // 5. 废片/来源离线/平台/绑定/有效片段变化 → 旧候选失效并按当前数据重算；人工锁定保留
  // ===========================================================================
  {
    const library = makeLibrary({
      facts: [{ id: 'f-inv', title: '床头置物', factText: '床头置物板可放绘本' }],
      themes: [{
        id: 'th-inv', title: '床头能置物', detail: '放入绘本', kind: 'core', factIds: ['f-inv'],
        visibleRequirements: [{ id: 'req-inv', text: '手从床头置物处放入绘本，拍清放入动作', factIds: ['f-inv'] }],
      }],
    });
    const batch = newBatch('失效重算');
    const m31 = bind(batch, await asset('inv-1'), 'M31', '淘宝信息流');
    saveAnalysisFor(m31, '放入绘本');
    saveEvidence(m31, library.summary, library.libraryId, library.revision, [rawSupported('req-inv', {
      evidenceFrames: [3], subject: '绘本', part: '床头置物处', direction: '放入',
      observedAction: '手把绘本放入床头置物槽', result: '绘本放好', reason: '图3 放入绘本',
    })]);
    const m32 = bind(batch, await asset('inv-2'), 'M32', '淘宝信息流');
    saveAnalysisFor(m32, '无关素材');
    saveEvidence(m32, library.summary, library.libraryId, library.revision, [
      { requirementId: 'req-inv', status: 'unsupported', seen: false, evidenceFrames: [], subject: null, part: null,
        direction: null, observedAction: null, result: null, reason: '画面未见放入绘本动作', uncertainReasons: [] },
    ]);
    const initial = readComparison(batch, library.libraryId);
    assert.equal(initial.status, 'complete');
    assert.equal(initial.themes[0]!.status, 'matched');
    assert.equal(initial.candidates.length, 1);
    const originalCandidate = initial.candidates[0]!;

    // 人工锁定（固定编号主片）在读取对照前后不变，对照不清除也不绕过。
    const rules0 = readFormulaSelectionRules(db, 'p', batch);
    const savedRules = saveFormulaSelectionRules(db, 'p', batch, {
      expectedInputRevision: rules0.inputRevision, expectedRulesRevision: rules0.saved?.revision ?? 0,
      scriptsSessionId: rules0.scriptsSessionId, rules: { primary: [{ logicalCode: 'M31', assetId: m31.assetId }], overrides: [] },
    });
    assert.equal(savedRules.saved?.rules.primary[0]?.assetId, m31.assetId);
    readComparison(batch, library.libraryId);
    readComparison(batch, library.libraryId, '淘宝信息流');
    const rulesAfterRead = readFormulaSelectionRules(db, 'p', batch);
    assert.deepEqual(rulesAfterRead.saved?.rules, savedRules.saved?.rules, '读取对照不改写人工锁定');
    assert.equal(rulesAfterRead.saved?.revision, savedRules.saved?.revision);
    const manualChoices = formulaLineManualChoices('s1', 1, rulesAfterRead.saved, [], []);
    assert.equal(manualChoices.primary.get('M31'), m31.assetId, '人工固定主片仍生效，最终由 line-matching 核验');

    // 5a. 有效片段/人工范围变化：M31 证据在图 3（0.60s），把人工范围改成 1.0–2.0s → 旧候选失效。
    const viewBeforeRange = readFormulaMaterialView(db, 'p', batch);
    const m31Item = viewBeforeRange.items.find(item => item.assetId === m31.assetId)!;
    const ranges0 = (await import('../lib/live-mixcut/formula/asset-ranges.ts')).readFormulaAssetRanges(db, 'p', batch);
    await saveFormulaAssetRanges(db, 'p', batch, {
      assetId: m31.assetId, contentFingerprint: m31.contentFingerprint,
      expectedInputRevision: ranges0.inputRevision,
      expectedRangeRevision: ranges0.items.find(item => item.assetId === m31.assetId)?.saved?.revision ?? 0,
      confirmed: true, ranges: [{ inUs: 1_000_000, outUs: 2_000_000 }],
    });
    const ranged = readComparison(batch, library.libraryId);
    assert.equal(ranged.status, 'complete');
    assert.notEqual(ranged.materialScopeFingerprint, initial.materialScopeFingerprint);
    assert.notEqual(ranged.comparisonFingerprint, initial.comparisonFingerprint);
    assert.equal(ranged.candidates.length, 0, '人工范围排除证据时间后旧候选不得沿用');
    assert.ok(ranged.themes[0]!.requirements[0]!.rejected[0]!.reasons
      .some(reason => reason.includes('不在当前有效片段内')));
    // 放宽人工范围重新包含 0.60s → 当前数据下重新命中。
    const ranges1 = (await import('../lib/live-mixcut/formula/asset-ranges.ts')).readFormulaAssetRanges(db, 'p', batch);
    await saveFormulaAssetRanges(db, 'p', batch, {
      assetId: m31.assetId, contentFingerprint: m31.contentFingerprint,
      expectedInputRevision: ranges1.inputRevision,
      expectedRangeRevision: ranges1.items.find(item => item.assetId === m31.assetId)?.saved?.revision ?? 0,
      confirmed: true, ranges: [{ inUs: 500_000, outUs: 2_500_000 }],
    });
    const reranged = readComparison(batch, library.libraryId);
    assert.equal(reranged.themes[0]!.status, 'matched');
    assert.equal(reranged.candidates.length, 1);
    void m31Item;

    // 5b. 废片：停用 M31 → 只剩 M32（未看到）→ 缺镜；恢复后重新命中；人工锁定仍保留。
    setFormulaMaterialDisabled(db, 'p', batch, m31.assetId, true);
    const disabled = readComparison(batch, library.libraryId);
    assert.equal(disabled.status, 'complete');
    assert.equal(disabled.themes[0]!.status, 'missing', '废片排除出当前范围后按剩余素材重算');
    assert.equal(disabled.candidates.length, 0);
    assert.equal(disabled.counts.materials.eligible, 1);
    assert.notEqual(disabled.materialScopeFingerprint, reranged.materialScopeFingerprint);
    assert.equal(readFormulaSelectionRules(db, 'p', batch).saved?.rules.primary[0]?.assetId, m31.assetId,
      '停用素材不自动清除人工锁定');
    setFormulaMaterialDisabled(db, 'p', batch, m31.assetId, false);
    const restored = readComparison(batch, library.libraryId);
    assert.equal(restored.themes[0]!.status, 'matched');

    // 5c. 来源离线：M31 的来源标 offline → 绑定不可用 → 缺镜；恢复健康 → 命中。
    db.prepare("UPDATE live_mixcut_asset_sources SET health='offline' WHERE assetId=?").run(m31.assetId);
    const offline = readComparison(batch, library.libraryId);
    assert.equal(offline.status, 'complete');
    assert.equal(offline.themes[0]!.status, 'missing');
    assert.equal(offline.candidates.length, 0);
    db.prepare("UPDATE live_mixcut_asset_sources SET health='healthy' WHERE assetId=?").run(m31.assetId);
    assert.equal(readComparison(batch, library.libraryId).themes[0]!.status, 'matched');

    // 5d. 平台：M31 只标了淘宝信息流；按小红书取时没有可用素材 → 待对照（不是缺镜）。
    const onTaobao = readComparison(batch, library.libraryId, '淘宝信息流');
    assert.equal(onTaobao.status, 'complete');
    assert.equal(onTaobao.themes[0]!.status, 'matched');
    const onXhs = readComparison(batch, library.libraryId, '小红书');
    assert.equal(onXhs.status, 'pending');
    assert.ok(onXhs.pendingReasons.some(reason => reason.includes('没有可对照的可用画面素材')));
    assert.equal(onXhs.themes[0]!.status, 'pending');
    assert.equal(onXhs.candidates.length, 0);
    assert.equal(onXhs.counts.materials.eligible, 0);
    // 改平台限制为小红书 → 淘宝范围无素材待对照，小红书范围命中（不沿用旧平台的“命中”）。
    const detailView = readFormulaMaterialView(db, 'p', batch).items.find(item => item.assetId === m31.assetId)!;
    await saveFormulaMaterialDetails(db, 'p', batch, {
      assetId: m31.assetId, platforms: { expectedRevision: detailView.detailsRevision, value: ['小红书'] },
    });
    const nowXhs = readComparison(batch, library.libraryId, '小红书');
    assert.equal(nowXhs.status, 'complete');
    assert.equal(nowXhs.themes[0]!.status, 'matched');
    assert.equal(nowXhs.candidates[0]!.material.platforms.includes('小红书'), true);
    const nowTaobao = readComparison(batch, library.libraryId, '淘宝信息流');
    assert.equal(nowTaobao.status, 'complete', '淘宝范围剩 M32（全平台素材 M31 已不在淘宝）');
    assert.equal(nowTaobao.themes[0]!.status, 'missing', '旧平台的命中不得沿用');
    assert.equal(nowTaobao.candidates.length, 0);
    assert.equal(nowTaobao.counts.materials.eligible, 1);
    const nowDouyin = readComparison(batch, library.libraryId, '抖音');
    assert.equal(nowDouyin.status, 'pending', '抖音没有任何可用素材→待对照');
    assert.equal(nowDouyin.counts.materials.eligible, 0);
    assert.notEqual(nowXhs.comparisonFingerprint, onXhs.comparisonFingerprint);

    // 5e. 当前素材绑定/原片位置变化：同素材新增更靠前的来源绑定 → 候选追溯绑定与指纹随之变化。
    const beforeRebind = readComparison(batch, library.libraryId);
    const aliasBinding = registerFormulaAssetBinding(db, 'p', batch, {
      assetId: m31.assetId, sourcePath: 'A机/M31_产品卖点展示_床头置物_全平台_单人出镜_放入绘本.mp4',
    });
    const afterRebind = readComparison(batch, library.libraryId);
    assert.notEqual(afterRebind.comparisonFingerprint, beforeRebind.comparisonFingerprint);
    const rebound = afterRebind.candidates[0]!;
    assert.equal(rebound.material.bindingId, aliasBinding.id, '当前展示绑定/原片位置进入候选追溯');
    assert.match(rebound.material.sourcePath, /^A机\//);
    assert.notEqual(rebound.material.bindingId, originalCandidate.material.bindingId);
    const rangesBeforeAlias = afterRebind.candidates[0]!.material;
    assert.equal(rangesBeforeAlias.assetId, m31.assetId);
    assert.equal(readComparison(batch, library.libraryId).candidates[0]!.material.bindingId, aliasBinding.id,
      '重复读取保持同一当前绑定');
  }

  console.log('live-mixcut-selling-point-comparison: 确定性对照/六状态/验收样例/计数口径/待对照/失效重算/隔离/幂等/人工锁定通过');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
