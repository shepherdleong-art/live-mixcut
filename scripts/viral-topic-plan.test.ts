// 工单 08：消费人群建议与可追溯选题计划（viral-topic-plan/1）。
// 全部使用隔离临时数据根、真实 SQLite、合成短视频与固定文本模型响应；不调用真实收费模型、不碰生产库。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'viral-topic-plan-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;
delete process.env.FINAL_EDIT_ALIGNMENT_MODEL;

const dbPath = path.join(root, 'workbench.db');
const db = new Database(dbPath);

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','选题');");
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { seedLiveMixcutProjects } = await import('./live-mixcut-test-helpers.ts');
  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  db.prepare("UPDATE live_mixcut_projects SET productName=? WHERE id='p'").run('XQ15A 云朵床');

  const topicPlan = await import('../lib/live-mixcut/viral/topic-plan.ts');
  const store = await import('../lib/live-mixcut/viral/topic-plan-store.ts');
  const evidenceModule = await import('../lib/live-mixcut/formula/material-selling-point-evidence.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { saveFormulaMaterialAnalysis, saveFormulaMaterialSellingPointEvidence } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { VIDEO_BOUNDARY_ANALYSIS_METHOD } = await import('../lib/media-core/adapters/video-analysis.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { BatchDomainError } = await import('../lib/live-mixcut/errors.ts');
  const { batchErrorResponse } = await import('../lib/live-mixcut/http-errors.ts');

  // -------------------------------------------------------------------------
  // 夹具：合成视频 / 绑定 / 画面分析 / 02 摘要库 / 03 定向证据
  // -------------------------------------------------------------------------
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
  const analysisSummary = '床头置物演示';
  function analysisOf(description = analysisSummary) {
    return {
      method: VIDEO_BOUNDARY_ANALYSIS_METHOD, durationUs: 3_000_000, summary: description,
      sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [],
      usableRanges: [{ startUs: 600_000, endUs: 2_500_000, qualityScore: 0.9 }],
      scenes: [{ startUs: 0, endUs: 3_000_000, description, labels: [], qualityScore: 0.9 }],
      folders: [],
    };
  }
  type Binding = ReturnType<typeof bind>;
  function saveAnalysisFor(binding: Binding, description = analysisSummary): void {
    saveFormulaMaterialAnalysis(db, 'p', {
      contentFingerprint: binding.contentFingerprint, analysis: analysisOf(description),
      provider: { id: 'fixture-vision', name: '假画面', model: 'fixture-vision/1' },
    });
  }
  const FRAME_TIMES_US = [0, 300_000, 600_000, 900_000, 1_200_000, 1_500_000, 1_800_000, 2_100_000, 2_400_000, 2_700_000];
  const FRAMES = FRAME_TIMES_US.map((timeUs, index) => ({ index: index + 1, timeUs }));
  function rawSupported(requirementId: string, over: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      requirementId, status: 'supported', seen: true, evidenceFrames: [3, 4], subject: null, part: null,
      direction: null, observedAction: null, result: null, reason: '画面证据清楚', uncertainReasons: [],
      ...over,
    };
  }
  function normalizeEvidence(summary: Record<string, unknown>, libraryId: string, revision: number, rawList: unknown[]) {
    const context = evidenceModule.buildSellingPointVisionContext({ libraryId, libraryRevision: revision, summary: summary as never });
    const request = evidenceModule.sellingPointVisionRequest(context, {
      id: 'fixture-vision', model: 'fixture-vision/1',
      imageCapacity: { maxImages: 10, maxEncodedBytes: 20 * 1024 * 1024 },
    });
    return evidenceModule.normalizeSellingPointVisionEvidence(rawList, { request, frames: FRAMES });
  }
  function saveEvidence(binding: Binding, summary: Record<string, unknown>, libraryId: string, revision: number, rawList: unknown[]) {
    const entry = normalizeEvidence(summary, libraryId, revision, rawList);
    saveFormulaMaterialSellingPointEvidence(db, 'p', {
      contentFingerprint: binding.contentFingerprint,
      set: { version: 'material-selling-point-evidence-set/1', entries: [entry as never] },
    });
  }

  interface FactDef { id: string; title: string; factText: string; detail?: string; limits?: unknown[]; checked?: boolean }
  interface ReqDef { id: string; text: string; factIds: string[] }
  interface ThemeDef {
    id: string; title: string; detail: string; kind: 'core' | 'info_only'; factIds: string[]; visibleRequirements?: ReqDef[];
  }
  let libraryRevision = 0;
  function makeLibrary(input: { facts: FactDef[]; themes: ThemeDef[]; productSummary?: string }) {
    libraryRevision += 1;
    const revision = libraryRevision;
    const libraryId = `lib-topic-${revision}`;
    const now = new Date().toISOString();
    const summary = {
      version: 'viral-selling-point-summary/1',
      productSummary: input.productSummary ?? '这款床把床头置物、软包与木质框架做在一起。',
      generatedAt: now,
      model: { id: 'summary-model', name: '归纳模型', model: 'summary/1' },
      themes: input.themes.map((theme, ordinal) => ({
        id: theme.id, ordinal, title: theme.title, detail: theme.detail, kind: theme.kind, factIds: theme.factIds,
        visibleRequirements: (theme.visibleRequirements ?? []).map(requirement => ({
          id: requirement.id, text: requirement.text, factIds: requirement.factIds,
        })),
      })),
    };
    const report = {
      sourceFingerprint: 'fixture-detail',
      pages: [{ pageIndex: 0, filename: '详情.jpg', width: 1200, height: 2000, tileCount: 1,
        productName: 'XQ15A 云朵床', category: '家具', subCategory: '床', brand: '测试' }],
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
        `详情页原文：${fact.factText}`, JSON.stringify(fact.limits ?? []), fact.checked === false ? 0 : 1, now);
    });
    return { libraryId, revision, summary };
  }
  function seedTemplates() {
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO live_mixcut_viral_template_libraries
      (id,revision,sourceFilename,sourceFingerprint,reportJson,importedAt) VALUES (?,?,?,?,?,?)`)
      .run('tpl-lib-1', 1, '模板夹具.xlsx', 'tpl-fixture-source', '{}', now);
    const insert = db.prepare(`INSERT INTO live_mixcut_viral_template_entries
      (id,libraryId,sourceRow,sourceTemplateId,scriptCode,category,subCategory,name,title,refText,
       structureText,structureSummary,status,disabled,createdAt)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,0,?)`);
    insert.run('tpl-a', 'tpl-lib-1', 1, 'tpl-src-1', 'J1', '床', '床头置物', '床边收纳开场', '床头放书的日常开场',
      '先问：睡前书往哪儿放？\n再说：床头能收好。\n结尾：看看详情。', '钩子>痛点>卖点>逼单', '先问再答', 'usable', now);
    insert.run('tpl-b', 'tpl-lib-1', 2, 'tpl-src-2', 'J2', '床', '卧室空间', '小卧室也能放', '床边空间怎么省',
      '先说床边挤。\n再讲床头收纳。\n结尾：看看详情。', '痛点>卖点>逼单', '痛点先行', 'usable', now);
    insert.run('tpl-dj', 'tpl-lib-1', 3, 'tpl-src-3', 'DJ1', '床', '抖音开场', '抖音床头收纳', '床头收纳一镜到底',
      '开头一句抓人。\n中间演示。\n结尾行动。', '钩子>卖点>逼单', '快节奏', 'usable', now);
    insert.run('tpl-off', 'tpl-lib-1', 4, 'tpl-src-4', 'J3', '床', '停用模板', '已停用模板', '停用',
      '停用', '', '', 'usable', now);
    db.prepare("UPDATE live_mixcut_viral_template_entries SET disabled=1 WHERE id='tpl-off'").run();
  }
  seedTemplates();

  // 主夹具：任务 XQ15A 云朵床；勾选事实 f1 床头置物（云朵款）、f2 木作、f5 靠背高度（云朵款）；
  // 未勾选 f3 承重 500 斤；勾选但不适用当前型号 f4 云栖专属 20 厘米。
  const LIB = makeLibrary({
    facts: [
      { id: 'f1', title: '床头置物', factText: '床头置物板可放绘本', limits: [{ kind: 'model', text: '仅适用云朵款' }] },
      { id: 'f2', title: '胡桃楸木', factText: '床头框架采用胡桃楸木', limits: [] },
      { id: 'f3', title: '未勾选承重', factText: '承重 500 斤', limits: [], checked: false },
      { id: 'f4', title: '云栖加宽', factText: '云栖款床头加宽 20 厘米', limits: [{ kind: 'model', text: '仅适用云栖款' }] },
      { id: 'f5', title: '加高软包', factText: '靠背高 97 厘米，软包能托住肩颈', limits: [{ kind: 'model', text: '仅适用云朵款' }] },
    ],
    themes: [
      {
        id: 'th-bed', title: '床头能置物', detail: '手从床头置物处放入或取走小物，拍清所用位置', kind: 'core',
        factIds: ['f1', 'f5'],
        visibleRequirements: [{ id: 'req-put', text: '手从床头置物处放入绘本，拍清放入动作和所用位置', factIds: ['f1'] }],
      },
      {
        id: 'th-wood', title: '床头木作', detail: '画面能看到床头木纹和框架', kind: 'core', factIds: ['f2'],
        visibleRequirements: [{ id: 'req-wood', text: '画面能看到床头木纹和框架', factIds: ['f2'] }],
      },
      {
        id: 'th-wide', title: '云栖加宽', detail: '云栖款适用', kind: 'core', factIds: ['f4'],
        visibleRequirements: [{ id: 'req-wide', text: '画面能看到加宽床头', factIds: ['f4'] }],
      },
    ],
  });
  const summary = LIB.summary;

  function evidenceForPut() {
    return [
      rawSupported('req-put', {
        evidenceFrames: [3, 4], subject: '绘本', part: '床头置物处', direction: '放入',
        observedAction: '手把绘本放入床头置物槽', result: '绘本放好', reason: '图3-4 手将绘本放入床头置物槽',
      }),
      { requirementId: 'req-wood', status: 'unsupported', seen: false, evidenceFrames: [], reason: '本画面未显示木纹框架', uncertainReasons: [] },
      { requirementId: 'req-wide', status: 'unsupported', seen: false, evidenceFrames: [], reason: '本画面未显示加宽床头', uncertainReasons: [] },
    ];
  }
  function evidenceForTake() {
    return [
      rawSupported('req-put', {
        evidenceFrames: [3, 4], subject: '绘本', part: '床头置物处', direction: '取出',
        observedAction: '手从床头置物处取走绘本', result: '绘本被取走', reason: '图3-4 手从床头取走绘本',
      }),
      { requirementId: 'req-wood', status: 'unsupported', seen: false, evidenceFrames: [], reason: '本画面未显示木纹框架', uncertainReasons: [] },
      { requirementId: 'req-wide', status: 'unsupported', seen: false, evidenceFrames: [], reason: '本画面未显示加宽床头', uncertainReasons: [] },
    ];
  }
  async function makePutBatch(label: string) {
    const batchId = newBatch(label);
    const m84 = bind(batchId, await asset('m84'), 'M84', '全平台');
    saveAnalysisFor(m84);
    saveEvidence(m84, summary, LIB.libraryId, LIB.revision, evidenceForPut());
    const m85 = bind(batchId, await asset('m85'), 'M85', '全平台');
    saveAnalysisFor(m85, '取走绘本');
    saveEvidence(m85, summary, LIB.libraryId, LIB.revision, evidenceForTake());
    return { batchId, m84, m85 };
  }

  // 假文本模型：记录每次调用，可按处理器返回 JSON 或等待中止/外部闸门。
  function makeTextModel(handler: (payload: Record<string, unknown>, callIndex: number, input: { signal: AbortSignal; systemPrompt: string; userPrompt: string }) => unknown | Promise<unknown>) {
    const calls: Array<{ systemPrompt: string; userPrompt: string; payload: Record<string, unknown> }> = [];
    const model = {
      id: 'fake-topic-text', name: '假选题模型', model: 'fake-topic/1',
      async complete(input: { systemPrompt: string; userPrompt: string; signal: AbortSignal }) {
        const payload = JSON.parse(input.userPrompt) as Record<string, unknown>;
        calls.push({ ...input, payload });
        return handler(payload, calls.length, input);
      },
    };
    return { model, calls };
  }
  const okAudience = (key: string, name: string, scene: string, painPoint: string, buyerQuestion: string, angle: string) => ({
    key, name, scene, painPoint, buyerQuestion, angle,
    reasoning: `依据已勾选的床头置物事实与 M84 放入实拍候选推测「${name}」的日常场景`,
  });
  const basePlan = (over: Record<string, unknown>) => ({
    platform: '淘宝信息流', primaryPointId: 'f1', auxiliaryPointIds: [], selectedFactIds: ['f1'],
    howProductSolves: '床头置物板可以把绘本收在伸手可及的位置', benefit: '睡前少走一趟书桌，床边更利落',
    angle: '从睡前收书这一件小事切入', candidateMaterialCodes: ['M84'], uncertainties: [], ...over,
  });
  // 验收样例（仅测试期望，不进入生产代码）：同一床头置物卖点下三个真正不同的人群/场景/问题/角度。
  const threeAudienceReply = {
    audiences: [
      okAudience('a1', '亲子共读家庭', '孩子刚睡着，家长还拿着绘本，起身收书怕惊动孩子', '起身收书怕惊动孩子', '孩子刚睡着，手里的绘本怎么就近收好？', '从合上书和放回床头切入，不承诺不会吵醒'),
      okAudience('a2', '小卧室家庭', '衣柜靠床边，额外摆床头柜会挡柜门', '床边放不下床头柜，书没处放', '床边放不下柜子，睡前看的书放哪儿？', '讲清床头已有收纳位置，不声称所有户型都适用'),
      okAudience('a3', '睡前阅读者', '每晚读几页就睡，书压在被子下，第二天难找', '书压在被子下，明晚想续读翻半天', '书压在被子下，明晚怎么才能一眼找到继续读？', '讲露出封面和伸手取书，不把取走画面当放回'),
    ],
    plans: [
      basePlan({ audienceKey: 'a1', scene: '孩子刚睡着，家长手里还拿着绘本', painPoint: '起身去书桌收书怕惊动孩子', buyerQuestion: '孩子刚睡着，手里的绘本怎么就近收好？', angle: '从合上书到放回床头的动作切入' }),
      basePlan({ audienceKey: 'a2', scene: '小卧室里衣柜紧挨床边，床边摆不下床头柜', painPoint: '多摆一个床头柜会挡衣柜门', buyerQuestion: '床边放不下柜子，睡前看的书该放哪儿？', angle: '从床边空间挤、讲清床头已有位置切入' }),
      basePlan({ audienceKey: 'a3', scene: '每晚睡前读几页，把书压在被子下面', painPoint: '第二天晚上想接着读，书压在被子里难找', buyerQuestion: '书压在被子下，明晚怎么一眼找到接着读？', angle: '从明晚续读翻找切入，讲露出封面好拿' }),
    ],
  };

  // =========================================================================
  // 1. 读取当前输入版本、适用事实与可用画面；只读不写事实层
  // =========================================================================
  const main = await makePutBatch('主批次');
  const batchId = main.batchId;
  const beforeRead = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='live_mixcut_viral_topic_plans'").get() as { n: number };
  assert.equal(beforeRead.n, 1, '新装库由 v1 schema 建表');
  const initial = store.readViralTopicPlanView(db, 'p', batchId);
  assert.equal(initial.revision, 0);
  assert.equal(initial.version, 'viral-topic-plan/1');
  assert.equal(initial.editable, true);
  assert.equal(initial.settings.audienceMode, 'auto');
  assert.equal(initial.inputs.libraryId, LIB.libraryId);
  assert.equal(initial.inputs.libraryRevision, LIB.revision);
  assert.deepEqual([...initial.inputs.checkedFactIds].sort(), ['f1', 'f2', 'f5']);
  assert.equal(initial.inputs.checkedFactsAllCount, 4);
  assert.equal(initial.inputs.excludedFacts.length, 1);
  assert.equal(initial.inputs.excludedFacts[0]!.factId, 'f4');
  assert.match(initial.inputs.excludedFacts[0]!.reason, /云栖|款式|型号/);
  assert.ok(initial.gaps.some(gap => gap.code === 'facts_excluded_by_model'));
  assert.equal(initial.gaps.some(gap => gap.code === 'no_checked_facts'), false);
  assert.equal(initial.audiences.all.length, 0);
  assert.equal(initial.plans.length, 0);
  assert.equal(initial.counts.requested, 1, '默认第一个平台 1 条计划');
  assert.equal(initial.counts.copies, 1);
  assert.ok(initial.templatesByPlatform['淘宝信息流'].some(entry => entry.entryId === 'tpl-a'));
  assert.equal(initial.templatesByPlatform['淘宝信息流'].some(entry => entry.entryId === 'tpl-dj'), false, '抖音专用模板不用于淘宝');
  assert.ok(initial.templatesByPlatform['抖音'].some(entry => entry.entryId === 'tpl-dj'));
  const tplRows = db.prepare("SELECT id,title FROM live_mixcut_viral_template_entries WHERE id IN ('tpl-a','tpl-b')").all();
  const afterReadRow = db.prepare("SELECT COUNT(*) AS n FROM live_mixcut_viral_topic_plans").get() as { n: number };
  assert.equal(afterReadRow.n, 0, '只读视图不写选题计划行（不创建/不更新 JSON）');
  void tplRows;

  // 旧 v1 数据库缺表：store 只读仍可打开且不建表；兼容补建只在集中 schema 层（打开/初始化时）完成。
  const freshTopicTableSql = (db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='live_mixcut_viral_topic_plans'").get() as { sql: string }).sql;
  const migrationsBeforeCompat = JSON.stringify(db.prepare('SELECT version, appliedAt FROM live_mixcut_schema_migrations ORDER BY version').all());
  db.exec('DROP TABLE live_mixcut_viral_topic_plans');
  const legacyRead = store.readViralTopicPlanView(db, 'p', batchId);
  assert.equal(legacyRead.revision, 0);
  assert.equal((db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='live_mixcut_viral_topic_plans'").get() as unknown), undefined);
  const schemaModule = await import('../lib/live-mixcut/schema.ts');
  assert.deepEqual(schemaModule.ensureLiveMixcutV1Compat(db), ['live_mixcut_viral_topic_plans'], '缺表的旧 v1 库由集中 schema 层补建');
  assert.deepEqual(schemaModule.ensureLiveMixcutV1Compat(db), [], '兼容补建幂等');
  const compatTopicTableSql = (db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='live_mixcut_viral_topic_plans'").get() as { sql: string }).sql;
  assert.equal(compatTopicTableSql, freshTopicTableSql, '旧 v1 库补建后的结构与 fresh v1 一致');
  assert.equal(JSON.stringify(db.prepare('SELECT version, appliedAt FROM live_mixcut_schema_migrations ORDER BY version').all()), migrationsBeforeCompat,
    '兼容补建不动迁移版本记录');

  const factRowsBefore = JSON.stringify(db.prepare('SELECT id,title,factText,detail,evidence,limitsJson,checked FROM live_mixcut_viral_selling_points ORDER BY id').all());
  const reportBefore = (db.prepare('SELECT reportJson FROM live_mixcut_viral_selling_point_libraries WHERE id=?').get(LIB.libraryId) as { reportJson: string }).reportJson;
  const analysisBefore = JSON.stringify(db.prepare('SELECT contentFingerprint, analysisJson FROM live_mixcut_formula_material_analysis ORDER BY contentFingerprint').all());

  // 清理辅助：统计/比较 JSON 值
  const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
  const assertConflict = (fn: () => unknown, pattern?: RegExp) => {
    assert.throws(fn, (error: unknown) => {
      assert.ok(error instanceof BatchDomainError, `期望 BatchDomainError，实际 ${String(error)}`);
      assert.equal(error.code, 'conflict');
      if (pattern) assert.match(error.message, pattern);
      const mapped = batchErrorResponse(error, { error: 'fallback', message: 'fallback' });
      assert.equal(mapped.status, 409);
      return true;
    });
  };
  const assertInvalid = (fn: () => unknown, pattern?: RegExp) => {
    assert.throws(fn, (error: unknown) => {
      assert.ok(error instanceof BatchDomainError, `期望 BatchDomainError，实际 ${String(error)}`);
      assert.equal(error.code, 'invalid_input');
      if (pattern) assert.match(error.message, pattern);
      const mapped = batchErrorResponse(error, { error: 'fallback', message: 'fallback' });
      assert.equal(mapped.status, 400);
      return true;
    });
  };

  // =========================================================================
  // 2. 设置：计划条数 ≠ 每稿份数；自动/指定人群与空集合不偷偷回退
  // =========================================================================
  {
    const rev0 = legacyRead.revision;
    const updated = store.updateViralTopicPlanSettings(db, 'p', batchId, {
      expectedRevision: rev0,
      patch: {
        platformCounts: { 淘宝信息流: 3, 抖音: 1, 小红书: 0, 详情页: 0 },
        copies: 2, voiceMode: 'narration',
        templateEntryIdsByPlatform: { 淘宝信息流: ['tpl-a', 'tpl-b'], 抖音: ['tpl-dj'] },
      },
    });
    assert.equal(updated.view.revision, 1);
    assert.deepEqual(updated.view.settings.platformCounts, { 淘宝信息流: 3, 抖音: 1, 小红书: 0, 详情页: 0 });
    assert.equal(updated.view.settings.copies, 2);
    assert.equal(updated.view.settings.voiceMode, 'narration');
    assert.equal(updated.view.counts.requested, 4);
    assert.equal(updated.view.counts.planned, 0);
    assert.equal(updated.view.counts.estimatedOutputs, 8, '预计产出份数 = 计划条数 × 每稿份数');
    assert.equal(updated.view.counts.shortfall, 4);
    assert.ok(updated.view.gaps.some(gap => gap.code === 'shortfall' && gap.message.includes('还差 4 条')));
    // 工单 09 选择器需要：指定了模板后，该平台仍列出全部可用且未停用模板，才能改选其他模板（不是只剩已选项）。
    assert.ok(updated.view.templatesByPlatform['淘宝信息流'].some(entry => entry.entryId === 'tpl-a'));
    assert.ok(updated.view.templatesByPlatform['淘宝信息流'].some(entry => entry.entryId === 'tpl-b'));
    assert.equal(updated.view.templatesByPlatform['淘宝信息流'].some(entry => entry.entryId === 'tpl-dj'), false);
    assert.ok(updated.view.templatesByPlatform['抖音'].some(entry => entry.entryId === 'tpl-dj'));
    assert.equal(updated.view.templatesByPlatform['抖音'].some(entry => entry.entryId === 'tpl-off'), false, '停用模板仍不列在可选模板中');
    assert.equal(updated.view.editable, true);
    // 非法设置
    assertInvalid(() => store.updateViralTopicPlanSettings(db, 'p', batchId, { expectedRevision: 1, patch: { copies: 0 } }), /份/);
    assertInvalid(() => store.updateViralTopicPlanSettings(db, 'p', batchId, { expectedRevision: 1, patch: { platformCounts: { 微博: 1 } } }), /平台/);
    assertInvalid(() => store.updateViralTopicPlanSettings(db, 'p', batchId, { expectedRevision: 1, patch: { voiceMode: 'original' } }), /声音方式/);
    assertInvalid(() => store.updateViralTopicPlanSettings(db, 'p', batchId, { expectedRevision: 1, patch: { templateEntryIdsByPlatform: { 淘宝信息流: ['tpl-dj'] } } }), /只适用于/);
    assertInvalid(() => store.updateViralTopicPlanSettings(db, 'p', batchId, { expectedRevision: 1, patch: { templateEntryIdsByPlatform: { 淘宝信息流: ['tpl-off'] } } }), /不在当前可用/);
    // 多窗口：旧修订冲突，且不改当前
    assertConflict(() => store.updateViralTopicPlanSettings(db, 'p', batchId, { expectedRevision: 0, patch: { copies: 3 } }), /当前修订 1/);
    assert.equal(store.readViralTopicPlanView(db, 'p', batchId).settings.copies, 2);
  }

  // 指定人群空集合：保存为 assigned + 空，不静默改回自动；生成前给可操作原因。
  {
    const emptyAssigned = store.setViralTopicPlanAudienceMode(db, 'p', batchId, {
      expectedRevision: 1, mode: 'assigned', audienceIds: [],
    });
    assert.equal(emptyAssigned.view.settings.audienceMode, 'assigned');
    assert.deepEqual(emptyAssigned.view.settings.assignedAudienceIds, []);
    assert.ok(emptyAssigned.view.gaps.some(gap => gap.code === 'empty_assigned_audiences' && gap.severity === 'blocking'));
    assert.equal(emptyAssigned.view.readiness.canGenerate, false);
    const fake = makeTextModel(() => threeAudienceReply);
    let conflictMessage = '';
    try {
      await store.generateViralTopicSuggestions(db, 'p', batchId, { expectedRevision: emptyAssigned.view.revision }, fake.model);
    } catch (error) {
      assert.ok(error instanceof BatchDomainError && error.code === 'conflict');
      conflictMessage = error.message;
    }
    assert.match(conflictMessage, /指定人群|没有选择任何人群/);
    assert.equal(fake.calls.length, 0, '空集合不调用模型');
    assert.equal(store.readViralTopicPlanView(db, 'p', batchId).settings.audienceMode, 'assigned', '不得偷偷改回自动');
    assertInvalid(() => store.setViralTopicPlanAudienceMode(db, 'p', batchId, {
      expectedRevision: emptyAssigned.view.revision, mode: 'assigned', audienceIds: ['aud-missing'],
    }), /人群/);
  }

  // 自定义人群 CRUD：纯文本、空白/重名/不适用主卖点校验、明确影响范围。
  let customAudienceId = '';
  {
    const view0 = store.readViralTopicPlanView(db, 'p', batchId);
    const created = store.createViralCustomAudience(db, 'p', batchId, {
      expectedRevision: view0.revision,
      name: '小卧室家庭', scene: '衣柜靠床边，额外摆床头柜会挡柜门', painPoint: '床边放不下床头柜，书没处放',
      buyerQuestion: '床边放不下柜子，睡前看的书放哪儿？', angle: '讲清床头已有收纳位置', primaryPointId: 'f1',
    });
    customAudienceId = created.audience.id;
    assert.equal(created.audience.source, 'custom');
    assert.equal(created.audience.isHypothesis, true);
    assert.match(created.audience.hypothesisNote, /不是真实消费者调研/);
    assert.deepEqual(created.audience.supportingFactIds, ['f1']);
    assert.equal(created.view.audiences.custom.length, 1);
    assertInvalid(() => store.createViralCustomAudience(db, 'p', batchId, {
      expectedRevision: created.view.revision, name: '   ', scene: 'x',
    }), /名称不能为空/);
    assertInvalid(() => store.createViralCustomAudience(db, 'p', batchId, {
      expectedRevision: created.view.revision, name: '小卧室家庭',
    }), /同名/);
    assertInvalid(() => store.createViralCustomAudience(db, 'p', batchId, {
      expectedRevision: created.view.revision, name: '新人群', primaryPointId: 'f3',
    }), /主卖点/);
    assertInvalid(() => store.createViralCustomAudience(db, 'p', batchId, {
      expectedRevision: created.view.revision, name: '新人群', buyerQuestion: '这款的床头置物到底怎么样？',
    }), /具体生活决策|套话/);
    // 指定模式选中自定义人群
    const assigned = store.setViralTopicPlanAudienceMode(db, 'p', batchId, {
      expectedRevision: created.view.revision, mode: 'assigned', audienceIds: [customAudienceId],
    });
    assert.equal(assigned.view.settings.audienceMode, 'assigned');
    assert.deepEqual(assigned.view.settings.assignedAudienceIds, [customAudienceId]);
    assert.equal(assigned.view.audiences.assigned.length, 1);
    assert.equal(assigned.view.gaps.some(gap => gap.code === 'empty_assigned_audiences'), false);
    assert.equal(assigned.view.readiness.canGenerate, true);
  }

  // =========================================================================
  // 3. 自动模式：显式生成三条不同人群的真实不同选题；依据可追溯且不回写事实层
  // =========================================================================
  {
    const view0 = store.readViralTopicPlanView(db, 'p', batchId);
    const auto = store.setViralTopicPlanAudienceMode(db, 'p', batchId, {
      expectedRevision: view0.revision, mode: 'auto',
    });
    // 自动模式无需预填：assignedAudienceIds 保留但被忽略，不要求任何人群。
    assert.equal(auto.view.settings.audienceMode, 'auto');
    const fake = makeTextModel(() => threeAudienceReply);
    const outcome = await store.generateViralTopicSuggestions(db, 'p', batchId, { expectedRevision: auto.view.revision }, fake.model);
    assert.equal(fake.calls.length, 1, '显式 POST 才调用一次模型');
    assert.equal(outcome.started, true);
    assert.equal(outcome.stale, false);
    assert.equal(outcome.reused, false);
    assert.equal(outcome.run?.state, 'completed');
    assert.equal(outcome.view.plans.length, 3, '计划条数 3 条，不是按每稿份数 2 生成 6 条');
    assert.equal(outcome.view.settings.copies, 2);
    assert.equal(outcome.view.counts.planned, 3);
    assert.equal(outcome.view.counts.plannedOutputs, 6);
    db.exec('SAVEPOINT check_info_only');
    try {
      db.prepare(`UPDATE live_mixcut_viral_selling_point_libraries
        SET reportJson=json_set(reportJson,'$.summary.themes[1].kind','info_only',
          '$.summary.themes[1].visibleRequirements',json('[]')) WHERE id=?`).run(LIB.libraryId);
      const info = store.readViralTopicPlanView(db, 'p', batchId);
      assert.equal(info.inputs.checkedFactIds.includes('f2'), true);
      assert.equal(info.inputs.primaryFactIds?.includes('f2'), false);
      assertInvalid(() => store.createViralCustomAudience(db, 'p', batchId, {
        expectedRevision: info.revision, name: '资料不能立题', primaryPointId: 'f2',
      }), /主卖点/);
    } finally {
      db.exec('ROLLBACK TO check_info_only; RELEASE check_info_only');
    }
    const updateLimit = db.prepare("UPDATE live_mixcut_viral_selling_points SET limitsJson=? WHERE id='f4'");
    updateLimit.run(JSON.stringify([{ kind: 'model', text: '仅适用 XQ15' }]));
    assert.equal(store.readViralTopicPlanView(db, 'p', batchId).inputs.checkedFactIds.includes('f4'), false,
      'XQ15A 不得使用仅适用 XQ15 的事实');
    updateLimit.run(JSON.stringify([{ kind: 'model', text: '仅适用云栖款' }]));
    db.prepare("UPDATE live_mixcut_viral_selling_points SET checked=0 WHERE id='f2'").run();
    const unrelated = store.readViralTopicPlanView(db, 'p', batchId);
    assert.ok(unrelated.plans.some(plan => !plan.selectedFactIds.includes('f2')));
    for (const plan of unrelated.plans.filter(plan => !plan.selectedFactIds.includes('f2'))) {
      assert.equal(plan.stale, false, '取消无关勾选不阻止其他选题写稿');
    }
    db.prepare("UPDATE live_mixcut_viral_selling_points SET checked=1 WHERE id='f2'").run();
    // 生成请求只带已勾选且适用的事实与脱敏后的画面候选，不含未勾选/不适用/其他型号。
    assert.equal(fake.calls.length, 1);
    interface PromptFact { id: string; footageByPlatform: Record<string, { status: string; candidates: Array<{ materialCode: string }> }>; }
    interface PromptPlatformRequest { platform: string; missingCount: number; }
    const payload = fake.calls[0]!.payload as { facts: PromptFact[]; platformRequests: PromptPlatformRequest[] };
    assert.deepEqual(payload.facts.map(fact => fact.id).sort(), ['f1', 'f2', 'f5']);
    const promptText = fake.calls[0]!.userPrompt + fake.calls[0]!.systemPrompt;
    assert.equal(promptText.includes('承重 500 斤'), false);
    assert.equal(promptText.includes('云栖款床头加宽 20 厘米'), false);
    assert.equal(promptText.includes('f3') && promptText.includes('"f3"'), false, '未勾选事实编号不进提示词');
    assert.equal(payload.facts.some(fact => fact.id === 'f4'), false);
    assert.match(fake.calls[0]!.systemPrompt, /不得从出镜者外貌推断/);
    assert.match(fake.calls[0]!.systemPrompt, /不是真实消费者调研|不代表真实消费者调研/);
    assert.match(fake.calls[0]!.systemPrompt, /这款的X到底怎么样/);
    assert.match(fake.calls[0]!.systemPrompt, /只替换人群称呼|只换称呼/);
    assert.equal(payload.platformRequests.find(item => item.platform === '淘宝信息流')!.missingCount, 3);
    assert.equal(payload.platformRequests.find(item => item.platform === '抖音')!.missingCount, 1);
    assert.equal(payload.facts.find(fact => fact.id === 'f1')!.footageByPlatform['淘宝信息流']!.status, 'candidate');
    assert.equal(payload.facts.find(fact => fact.id === 'f1')!.footageByPlatform['淘宝信息流']!.candidates[0]!.materialCode, 'M84');

    // 三条计划字段完整、稳定身份、输入版本、人群/场景/问题/角度真正不同。
    const plans = outcome.view.plans;
    const ids = new Set(plans.map(plan => plan.id));
    assert.equal(ids.size, 3);
    for (const plan of plans) {
      assert.match(plan.id, /^tp_/);
      assert.equal(plan.source, 'ai');
      assert.equal(plan.platform, '淘宝信息流');
      assert.equal(plan.voiceMode, 'narration');
      assert.equal(plan.template.entryId.startsWith('tpl-'), true);
      assert.equal(plan.template.entryId === 'tpl-dj', false, '抖音专用模板不能配到淘宝');
      assert.equal(plan.audience.origin, 'ai');
      assert.equal(plan.audience.source, 'ai_auto');
      assert.equal(plan.audience.isHypothesis, true);
      assert.match(plan.audience.hypothesisNote, /创作假设/);
      assert.equal(plan.primaryPointId, 'f1');
      assert.deepEqual(plan.selectedFactIds, ['f1']);
      assert.equal(plan.selectedFacts.length, 1);
      const fact = plan.selectedFacts[0]!;
      assert.equal(fact.factId, 'f1');
      assert.equal(fact.factText, '床头置物板可放绘本');
      assert.equal(fact.evidenceQuote, '详情页原文：床头置物板可放绘本');
      assert.deepEqual(fact.limits, [{ kind: 'model', text: '仅适用云朵款' }]);
      assert.ok(fact.evidenceRefs.length >= 1);
      assert.equal(fact.libraryId, LIB.libraryId);
      assert.equal(fact.libraryRevision, LIB.revision);
      assert.equal(fact.checked, true);
      assert.equal(plan.snapshots.libraryId, LIB.libraryId);
      assert.equal(plan.snapshots.libraryRevision, LIB.revision);
      assert.match(plan.snapshots.inputFingerprint, /^[0-9a-f]{64}$/);
      assert.equal(plan.candidates.length, 1);
      assert.equal(plan.candidates[0]!.materialCode, 'M84');
      assert.equal(plan.candidates[0]!.usableInUs, 600_000);
      assert.equal(plan.candidates[0]!.usableOutUs, 2_500_000);
      assert.deepEqual(plan.candidates[0]!.evidenceFrames, [3, 4]);
      assert.deepEqual(plan.candidates[0]!.evidenceTimesUs, [600_000, 900_000]);
      assert.ok(plan.candidates[0]!.bindingId);
      assert.ok(plan.candidates[0]!.sourcePath.includes('M84'));
      assert.equal(plan.candidates[0]!.sourceHealth, 'healthy');
      assert.equal(plan.evidenceStatus, 'available');
      assert.equal(plan.boundary.canClaimDemo, true);
      assert.equal(plan.footage.some(item => item.status === 'candidate' && item.materialCode === 'M84'), true);
      assert.equal(plan.selectedFacts.some(item => item.factId === 'f3' || item.factId === 'f4'), false);
      assert.equal(typeof plan.howProductSolves, 'string');
      assert.equal(typeof plan.benefit, 'string');
      assert.equal(typeof plan.angle, 'string');
    }
    // 三个样例：真正区分哄睡收书 / 柜门空间 / 次日续读，不是只换称呼。
    const byAudience = new Map(plans.map(plan => [plan.audience.name, plan]));
    assert.ok(byAudience.has('亲子共读家庭') && byAudience.has('小卧室家庭') && byAudience.has('睡前阅读者'));
    assert.match(byAudience.get('亲子共读家庭')!.buyerQuestion, /刚睡着|收好/);
    assert.match(byAudience.get('小卧室家庭')!.buyerQuestion, /柜子|放哪儿/);
    assert.match(byAudience.get('睡前阅读者')!.buyerQuestion, /明晚|找到/);
    assert.notEqual(byAudience.get('亲子共读家庭')!.scene, byAudience.get('小卧室家庭')!.scene);
    for (let i = 0; i < plans.length; i += 1) {
      for (let j = i + 1; j < plans.length; j += 1) {
        assert.equal(topicPlan.viralTopicPlansTooSimilar(plans[i]!, plans[j]!), false, '三个人群样例场景/痛点/问题/角度必须不同');
      }
    }
    // AI 人群只作为创作假设存进选题计划文档（不是卖点库/基础观察）。
    assert.equal(outcome.view.audiences.ai.length, 3);
    for (const audience of outcome.view.audiences.ai) {
      assert.equal(audience.isHypothesis, true);
      assert.match(audience.hypothesisNote, /创作假设/);
    }
    // 事实层、卖点库、画面分析均未被改写。
    assert.equal(JSON.stringify(db.prepare('SELECT id,title,factText,detail,evidence,limitsJson,checked FROM live_mixcut_viral_selling_points ORDER BY id').all()), factRowsBefore);
    assert.equal((db.prepare('SELECT reportJson FROM live_mixcut_viral_selling_point_libraries WHERE id=?').get(LIB.libraryId) as { reportJson: string }).reportJson, reportBefore);
    assert.equal(JSON.stringify(db.prepare('SELECT contentFingerprint, analysisJson FROM live_mixcut_formula_material_analysis ORDER BY contentFingerprint').all()), analysisBefore);

    // 相同输入幂等复用：再次 POST 不重复调用模型、不新增选题。
    const revNow = outcome.view.revision;
    const second = await store.generateViralTopicSuggestions(db, 'p', batchId, { expectedRevision: revNow }, fake.model);
    assert.equal(fake.calls.length, 1, '相同输入第二次不调用模型');
    assert.equal(second.reused, true);
    assert.equal(second.view.plans.length, 3);
    assert.deepEqual(second.view.plans.map(plan => plan.id).sort(), [...ids].sort());
    assert.equal(second.view.revision, revNow, '复用不写库、不加修订');
  }

  // =========================================================================
  // 4. 纯校验：具体生活问句、只换称呼、数字/材质/实测/型号/演示边界
  // =========================================================================
  {
    assert.equal(topicPlan.isGenericViralTopicQuestion('这款的床头置物到底怎么样？'), true);
    assert.equal(topicPlan.isGenericViralTopicQuestion('这款产品到底好不好？'), true);
    assert.equal(topicPlan.isGenericViralTopicQuestion('床边放不下柜子，床头能代替床头柜吗？'), false);
    const swapBase = {
      scene: '孩子刚睡着，家长手里还拿着绘本', painPoint: '起身收书怕惊动孩子',
      buyerQuestion: '孩子刚睡着，手里的绘本怎么就近收好？', angle: '从合上书到放回床头切入',
    };
    assert.equal(topicPlan.viralTopicPlansTooSimilar(
      { ...swapBase, audience: { name: '亲子共读家庭' } },
      { ...swapBase, audience: { name: '小卧室家庭' } },
    ), true, '只替换人群称呼必须识别为重复');
    assert.equal(topicPlan.viralTopicPlansTooSimilar(
      { ...swapBase, audience: { name: '亲子共读家庭' } },
      {
        scene: '每晚读几页，书压在被子下面', painPoint: '第二天书压在被子里面难找',
        buyerQuestion: '书压在被子下，明晚怎么一眼找到接着读？', angle: '从明晚续读翻找切入',
        audience: { name: '睡前阅读者' },
      },
    ), false);

    const f1basis = topicPlan.viralTopicFactBasisOf({
      id: 'f1', ordinal: 0, title: '床头置物', factText: '床头置物板可放绘本', detail: '',
      evidence: '详情页原文：床头置物板可放绘本', limits: [{ kind: 'model', text: '仅适用云朵款' }],
      checked: true, pageIndexes: [0], evidenceRefs: [{ pageIndex: 0, tileRef: 'tile_1' }],
      riskLevel: 'low', evidenceGate: 'passed',
    } as never, LIB.libraryId, LIB.revision);
    const f5basis = topicPlan.viralTopicFactBasisOf({
      id: 'f5', ordinal: 4, title: '加高软包', factText: '靠背高 97 厘米，软包能托住肩颈', detail: '',
      evidence: '详情页原文：靠背高 97 厘米，软包能托住肩颈', limits: [{ kind: 'model', text: '仅适用云朵款' }],
      checked: true, pageIndexes: [0], evidenceRefs: [{ pageIndex: 0, tileRef: 'tile_2' }],
      riskLevel: 'low', evidenceGate: 'passed',
    } as never, LIB.libraryId, LIB.revision);
    const m84candidates = store.readViralTopicPlanView(db, 'p', batchId).plans[0]!.candidates;
    assert.equal(m84candidates[0]!.materialCode, 'M84');
    const check = (fields: Array<{ field: string; text: string }>, facts = [f1basis], candidates = m84candidates) =>
      topicPlan.checkViralTopicTextEvidence({ fields, facts, verifiedCandidates: candidates, productModelNames: ['XQ15A 云朵床'] });
    assert.ok(check([{ field: 'benefit', text: '靠背有 98 厘米高' }], [f1basis, f5basis])
      .some(issue => issue.code === 'unsupported_number' && issue.token === '98'));
    assert.ok(check([{ field: 'howProductSolves', text: '床头框架采用实木，结实耐用' }])
      .some(issue => issue.code === 'unsupported_claim' && issue.message.includes('实木')));
    assert.ok(check([{ field: 'benefit', text: '实测承重更强' }])
      .some(issue => issue.code === 'unsupported_measurement' && issue.token === '实测'));
    assert.ok(check([{ field: 'benefit', text: 'XC9Z 同款也是这个配置' }])
      .some(issue => issue.code === 'unsupported_model' && issue.token === 'XC9Z'));
    assert.ok(check([{ field: 'howProductSolves', text: '实拍演示把绘本放回床头' }], [f1basis], [])
      .some(issue => issue.code === 'unsupported_demo' && /没有已验证候选画面/.test(issue.message)));
    assert.equal(check([{ field: 'howProductSolves', text: '实拍演示把绘本放入床头置物槽' }])
      .some(issue => issue.code === 'unsupported_demo'), false, '有对应方向候选时可写实拍演示');
    assert.ok(check([{ field: 'howProductSolves', text: '实拍演示把绘本放回床头' }])
      .some(issue => issue.code === 'unsupported_demo'), '候选方向是放入，不能写成放回');
    assert.deepEqual(check([{ field: 'benefit', text: '靠背高 97 厘米，床头置物板放绘本' }], [f1basis, f5basis]), []);
  }

  // =========================================================================
  // 5. 校验失败/重试反馈/数量不足不凑数/证据不足边界（独立批次，不污染主批次）
  // =========================================================================
  {
    const vb = await makePutBatch('校验');
    let vbView = store.readViralTopicPlanView(db, 'p', vb.batchId);
    const set2 = store.updateViralTopicPlanSettings(db, 'p', vb.batchId, {
      expectedRevision: vbView.revision,
      patch: { platformCounts: { 淘宝信息流: 2, 抖音: 0, 小红书: 0, 详情页: 0 } },
    });
    vbView = set2.view;
    assert.equal(vbView.revision, 1);

    const badAudience = okAudience('a1', '亲子共读家庭', '孩子刚睡着，家长手里还拿着绘本', '起身收书怕惊动孩子', '孩子刚睡着，手里的绘本怎么就近收好？', '从合上书和放回床头切入');
    const badReply = {
      audiences: [badAudience],
      plans: [basePlan({
        audienceKey: 'a1', scene: '孩子刚睡着，家长手里还拿着绘本', painPoint: '起身收书怕惊动孩子',
        buyerQuestion: '孩子刚睡着，手里的绘本怎么就近收好？', angle: '从合上书和放回床头切入',
        benefit: '承重 500 斤也没问题',
      })],
    };
    const badModel = makeTextModel(() => badReply);
    const failed = await store.generateViralTopicSuggestions(db, 'p', vb.batchId, { expectedRevision: vbView.revision }, badModel.model);
    assert.equal(badModel.calls.length, 2, '校验失败带反馈重试一次');
    assert.match(badModel.calls[1]!.userPrompt, /上一次输出未通过/);
    assert.match(badModel.calls[1]!.userPrompt, /500|承重/);
    assert.equal(failed.run?.state, 'failed');
    assert.equal(failed.view.plans.length, 0, '失败不产生/不保留假计划');
    assert.match(failed.message ?? '', /未通过检查/);
    assert.ok(failed.run?.issues.some(issue => issue.code === 'unsupported_number' || issue.code === 'unsupported_claim'));

    // 模型只给 1 条（请求 2 条）：完成但标缺口、不凑数；只调用一次。
    const singleAudience = okAudience('a1', '亲子共读家庭', '孩子刚睡着，家长手里还拿着绘本', '起身收书怕惊动孩子', '孩子刚睡着，手里的绘本怎么就近收好？', '从合上书和放回床头切入');
    const singleReply = {
      audiences: [singleAudience],
      plans: [basePlan({
        audienceKey: 'a1', scene: '孩子刚睡着，家长手里还拿着绘本', painPoint: '起身收书怕惊动孩子',
        buyerQuestion: '孩子刚睡着，手里的绘本怎么就近收好？', angle: '从合上书和放回床头切入',
      })],
    };
    const good1 = makeTextModel(() => singleReply);
    vbView = store.readViralTopicPlanView(db, 'p', vb.batchId);
    const partial = await store.generateViralTopicSuggestions(db, 'p', vb.batchId, { expectedRevision: vbView.revision }, good1.model);
    assert.equal(good1.calls.length, 1);
    assert.equal(partial.run?.state, 'completed');
    assert.equal(partial.run?.partial, true);
    assert.equal(partial.run?.progress.generatedByPlatform['淘宝信息流'], 1);
    assert.equal(partial.view.plans.length, 1);
    assert.match(partial.message ?? '', /还差 1 条|还差 1/);
    assert.ok(partial.view.gaps.some(gap => gap.code === 'shortfall' && /还差 1 条/.test(gap.message)));
    const savedPlanId = partial.view.plans[0]!.id;
    const savedPlanSnapshot = clone(partial.view.plans[0]!);

    // 再补第 2 条：模型只换人群称呼、场景/痛点/问题/角度重复 → 两次都拒，已有计划原样保留。
    const swapReply = {
      audiences: [okAudience('a2', '小卧室家庭', '孩子刚睡着，家长手里还拿着绘本', '起身收书怕惊动孩子', '孩子刚睡着，手里的绘本怎么就近收好？', '从合上书和放回床头切入')],
      plans: [basePlan({
        audienceKey: 'a2', scene: '孩子刚睡着，家长手里还拿着绘本', painPoint: '起身收书怕惊动孩子',
        buyerQuestion: '孩子刚睡着，手里的绘本怎么就近收好？', angle: '从合上书和放回床头切入',
      })],
    };
    const swapModel = makeTextModel(() => swapReply);
    vbView = store.readViralTopicPlanView(db, 'p', vb.batchId);
    const swapFailed = await store.generateViralTopicSuggestions(db, 'p', vb.batchId, { expectedRevision: vbView.revision, retry: true }, swapModel.model);
    assert.equal(swapModel.calls.length, 2, '只换称呼同样重试一次后拒绝');
    assert.equal(swapFailed.run?.state, 'failed');
    assert.match(swapFailed.message ?? '', /只换称呼|重复同一场景/);
    assert.equal(swapFailed.view.plans.length, 1);
    assert.deepEqual(clone(swapFailed.view.plans[0]!), savedPlanSnapshot, '失败/取消不能丢已有计划与手改');

    // 换真正不同的小卧室人群 → 补齐成功。
    const secondReply = {
      audiences: [okAudience('a2', '小卧室家庭', '小卧室里衣柜紧挨床边，床边摆不下床头柜', '多摆一个床头柜会挡衣柜门', '床边放不下柜子，睡前看的书该放哪儿？', '从床边空间挤、讲清床头已有位置切入')],
      plans: [basePlan({
        audienceKey: 'a2', scene: '小卧室里衣柜紧挨床边，床边摆不下床头柜', painPoint: '多摆一个床头柜会挡衣柜门',
        buyerQuestion: '床边放不下柜子，睡前看的书该放哪儿？', angle: '从床边空间挤、讲清床头已有位置切入',
      })],
    };
    const good2 = makeTextModel(() => secondReply);
    vbView = store.readViralTopicPlanView(db, 'p', vb.batchId);
    const filled = await store.generateViralTopicSuggestions(db, 'p', vb.batchId, { expectedRevision: vbView.revision, retry: true }, good2.model);
    assert.equal(filled.run?.state, 'completed');
    assert.equal(filled.run?.partial, false);
    assert.equal(filled.view.plans.length, 2);
    assert.equal(filled.view.plans[0]!.id, savedPlanId, '第一条已有选题身份不变');

    // 主卖点 f2 只有落选/缺镜证据：计划仍可入库但标不可用 + 补拍/仅文字边界，不得写成已拍演示。
    const set3 = store.updateViralTopicPlanSettings(db, 'p', vb.batchId, {
      expectedRevision: filled.view.revision,
      patch: { platformCounts: { 淘宝信息流: 3, 抖音: 0, 小红书: 0, 详情页: 0 } },
    });
    const woodReply = {
      audiences: [okAudience('w1', '养猫家庭', '家里养猫，猫总在床边蹭来蹭去', '担心床头木架细节粗糙、和房间风格不搭', '床头木架到底耐不耐看，会不会显得廉价？', '从木纹和框架细节切入')],
      plans: [basePlan({
        audienceKey: 'w1', primaryPointId: 'f2', auxiliaryPointIds: [], selectedFactIds: ['f2'],
        candidateMaterialCodes: [], scene: '家里养猫，猫总在床边蹭来蹭去', painPoint: '担心床头木架细节粗糙、和房间风格不搭',
        buyerQuestion: '床头木架到底耐不耐看，会不会显得廉价？', angle: '从木纹和框架细节切入',
        howProductSolves: '床头框架采用胡桃楸木', benefit: '木纹自然，看着更有质感',
      })],
    };
    const woodModel = makeTextModel(() => woodReply);
    const woodOutcome = await store.generateViralTopicSuggestions(db, 'p', vb.batchId, { expectedRevision: set3.view.revision }, woodModel.model);
    const woodPlan = woodOutcome.view.plans.find(plan => plan.primaryPointId === 'f2');
    assert.ok(woodPlan, '只有文字依据的事实仍可形成文字策划');
    assert.equal(woodPlan!.candidates.length, 0);
    assert.equal(woodPlan!.evidenceStatus, 'unavailable');
    assert.equal(woodPlan!.boundary.canClaimDemo, false);
    assert.equal(woodPlan!.boundary.needsShoot, true);
    assert.match(woodPlan!.boundary.textOnlyNote ?? '', /缺镜|补拍|仅文字/);
    assert.ok(woodPlan!.uncertainties.some(text => text.includes('缺镜')));
    console.log('section 1-5 ok');
  }

  // =========================================================================
  // 6. 单条修改/新增/删除/显式重排只动指定范围；锁定/人工项保留并给冲突
  // =========================================================================
  {
    const mainView = store.readViralTopicPlanView(db, 'p', batchId);
    assert.equal(mainView.plans.length, 3);
    const [p0, p1, p2] = mainView.plans;
    assert.ok(p0 && p1 && p2);
    const beforeEdit = clone(mainView.plans);

    // 仅改一条的人群/切入角度：保留主卖点、选中事实、仍适用候选、其他选题。
    const edited = store.updateViralTopicPlanItem(db, 'p', batchId, {
      expectedRevision: mainView.revision, planId: p0.id,
      patch: {
        buyerQuestion: '孩子刚睡着，手里的绘本能不能不惊动孩子地收好？',
        angle: '从合上书轻放床头的细节切入',
      },
    });
    assert.equal(edited.view.revision, mainView.revision + 1);
    const edited0 = edited.view.plans.find(plan => plan.id === p0.id)!;
    assert.equal(edited0.source, 'manual');
    assert.equal(edited0.editedByOperator, true);
    assert.equal(edited0.locked, true);
    assert.equal(edited0.primaryPointId, p0.primaryPointId);
    assert.deepEqual(edited0.selectedFactIds, p0.selectedFactIds);
    assert.deepEqual(edited0.selectedFacts, p0.selectedFacts);
    assert.deepEqual(edited0.candidates, p0.candidates);
    assert.equal(edited0.audience.id, p0.audience.id);
    assert.equal(edited0.buyerQuestion, '孩子刚睡着，手里的绘本能不能不惊动孩子地收好？');
    assert.equal(edited0.angle, '从合上书轻放床头的细节切入');
    for (const other of [p1, p2]) {
      assert.deepEqual(edited.view.plans.find(plan => plan.id === other.id), beforeEdit.find(plan => plan.id === other.id),
        '改一条不得重排或改写其他选题/人工修改/候选');
    }

    // 改成与另一条只差人群称呼/同场景痛点问题角度 → 拒绝。
    assertInvalid(() => store.updateViralTopicPlanItem(db, 'p', batchId, {
      expectedRevision: edited.view.revision, planId: p1.id,
      patch: { scene: edited0.scene, painPoint: edited0.painPoint, buyerQuestion: edited0.buyerQuestion, angle: edited0.angle },
    }), /只换称呼|重复同一场景|已有选题/);
    // 旧修订（双窗口）不能写当前。
    assertConflict(() => store.updateViralTopicPlanItem(db, 'p', batchId, {
      expectedRevision: mainView.revision, planId: p0.id, patch: { angle: '旧窗口写入' },
    }), /当前修订/);
    assert.equal(store.readViralTopicPlanView(db, 'p', batchId).plans.find(plan => plan.id === p0.id)!.angle, edited0.angle);

    // 人工新增：纯文本人群/事实范围/候选校验；来源 manual、默认锁定。
    const added = store.addViralTopicPlan(db, 'p', batchId, {
      expectedRevision: edited.view.revision,
      plan: {
        platform: '淘宝信息流', audienceId: customAudienceId,
        scene: '租房卧室很小，床头旁边只有一把椅子放书', painPoint: '夜里想找一本书还得起身翻椅子',
        buyerQuestion: '床尾没柜子，手机和书放哪儿顺手？', primaryPointId: 'f1',
        auxiliaryPointIds: [], selectedFactIds: ['f1'],
        howProductSolves: '床头置物板可以把绘本收在伸手可及的位置', benefit: '睡前少走一趟书桌，床边更利落',
        angle: '从夜里顺手归位小物切入', candidateMaterialCodes: ['M84'],
      },
    });
    assert.match(added.plan.id, /^tp_/);
    assert.equal(added.plan.source, 'manual');
    assert.equal(added.plan.editedByOperator, true);
    assert.equal(added.plan.locked, true);
    assert.equal(added.plan.audience.id, customAudienceId);
    assert.equal(added.plan.audience.origin, 'custom');
    // 用事务回滚，后续示例仍使用原修订。
    db.exec('SAVEPOINT check_audience_scope');
    try {
      const restricted = store.setViralTopicPlanAudienceMode(db, 'p', batchId, {
        expectedRevision: added.view.revision, mode: 'assigned', audienceIds: [],
      });
      assert.match(restricted.view.plans.find(plan => plan.id === added.plan.id)!.staleReasons.join(''), /指定集合/);
    } finally {
      db.exec('ROLLBACK TO check_audience_scope; RELEASE check_audience_scope');
    }
    assert.equal(added.plan.audience.source, 'custom');
    assert.equal(added.plan.voiceMode, 'narration');
    assert.ok(['tpl-a', 'tpl-b'].includes(added.plan.template.entryId));
    assert.deepEqual(added.plan.candidates.map(candidate => candidate.materialCode), ['M84']);
    assert.equal(added.plan.selectedFacts[0]!.factId, 'f1');
    assert.ok(added.view.gaps.some(gap => gap.code === 'over_plan:淘宝信息流'), '超出计划条数保留并标出');
    assert.equal(added.view.counts.planned, 4);
    // 未勾选/不适用事实、只换称呼重复、未知人群都拒绝。
    assertInvalid(() => store.addViralTopicPlan(db, 'p', batchId, {
      expectedRevision: added.view.revision,
      plan: {
        platform: '淘宝信息流', audienceId: customAudienceId, scene: '另一个场景', painPoint: '另一个痛点',
        buyerQuestion: '另一个问题？', primaryPointId: 'f3', howProductSolves: '床头可以放东西',
        benefit: '方便', angle: '别的角度', selectedFactIds: ['f3'], candidateMaterialCodes: [],
      },
    }), /主卖点|已勾选|事实/);
    assertInvalid(() => store.addViralTopicPlan(db, 'p', batchId, {
      expectedRevision: added.view.revision,
      plan: {
        platform: '淘宝信息流', audienceId: customAudienceId, scene: edited0.scene, painPoint: edited0.painPoint,
        buyerQuestion: edited0.buyerQuestion, angle: edited0.angle, primaryPointId: 'f1',
        howProductSolves: '床头置物板可以把绘本收在伸手可及的位置', benefit: '睡前少走一趟书桌',
        selectedFactIds: ['f1'], candidateMaterialCodes: ['M84'],
      },
    }), /只换称呼|重复同一场景|已有选题/);
    assert.throws(() => store.addViralTopicPlan(db, 'p', batchId, {
      expectedRevision: added.view.revision,
      plan: {
        platform: '淘宝信息流', audienceId: 'aud-missing', scene: '无关场景文案', painPoint: '无关痛点文案',
        buyerQuestion: '无关问题怎么解决？', primaryPointId: 'f1', howProductSolves: '床头可以收好绘本',
        benefit: '更省事', angle: '从床头收书切入', selectedFactIds: ['f1'], candidateMaterialCodes: ['M84'],
      },
    }), (error: unknown) => error instanceof BatchDomainError && error.code === 'not_found');

    // 删除只影响该条；其他选题、人工修改与候选原样。
    const beforeDelete = clone(added.view.plans);
    const manualId = added.plan.id;
    const deleted = store.deleteViralTopicPlanItem(db, 'p', batchId, {
      expectedRevision: added.view.revision, planId: manualId,
    });
    assert.equal(deleted.view.plans.some(plan => plan.id === manualId), false);
    assert.deepEqual(clone(deleted.view.plans), beforeDelete.filter(plan => plan.id !== manualId));
    assert.throws(() => store.deleteViralTopicPlanItem(db, 'p', batchId, {
      expectedRevision: deleted.view.revision, planId: manualId,
    }), (error: unknown) => error instanceof BatchDomainError && error.code === 'not_found');

    // 显式批量：只更新指定未锁定项，锁定的 p0 出冲突且不改。
    const setBulk = store.updateViralTopicPlanSettings(db, 'p', batchId, {
      expectedRevision: deleted.view.revision,
      patch: { voiceMode: 'mixed', templateEntryIdsByPlatform: { 淘宝信息流: ['tpl-b', 'tpl-a'], 抖音: ['tpl-dj'] } },
    });
    const beforeBulk = setBulk.view;
    const applied = store.bulkViralTopicPlans(db, 'p', batchId, {
      expectedRevision: beforeBulk.revision, action: 'apply_settings', scope: 'planIds', planIds: [p0.id, p1.id],
    });
    assert.ok(applied.conflicts.some(item => item.planId === p0.id && /锁定|人工/.test(item.reason)));
    assert.equal(applied.view.plans.find(plan => plan.id === p0.id)!.voiceMode, 'narration');
    assert.equal(applied.view.plans.find(plan => plan.id === p0.id)!.template.entryId, beforeBulk.plans.find(plan => plan.id === p0.id)!.template.entryId);
    assert.equal(applied.view.plans.find(plan => plan.id === p1.id)!.voiceMode, 'mixed');
    assert.equal(applied.view.plans.find(plan => plan.id === p1.id)!.template.entryId, 'tpl-b');
    assert.deepEqual(applied.view.plans.find(plan => plan.id === p2.id), beforeBulk.plans.find(plan => plan.id === p2.id));
    assert.ok(applied.affectedPlanIds.includes(p1.id));

    // 显式重排：锁定的 p0 保持原位并出冲突，其余按指定顺序排列，内容/候选不重排。
    const ordered = store.bulkViralTopicPlans(db, 'p', batchId, {
      expectedRevision: applied.view.revision, action: 'reorder', scope: 'unlocked', order: [p2.id, p1.id, p0.id],
    });
    assert.deepEqual(ordered.view.plans.map(plan => plan.id), [p0.id, p2.id, p1.id]);
    assert.ok(ordered.conflicts.some(item => item.planId === p0.id));
    for (const plan of ordered.view.plans) {
      assert.deepEqual(plan.candidates, applied.view.plans.find(item => item.id === plan.id)!.candidates);
      assert.equal(plan.primaryPointId, 'f1');
    }

    // 显式指定人群重排：只改未锁定项，按目标人群资料改场景/痛点/问题/角度，候选保留；锁定项冲突不改。
    const reassigned = store.bulkViralTopicPlans(db, 'p', batchId, {
      expectedRevision: ordered.view.revision, action: 'reassign_audiences', scope: 'planIds', planIds: [p1.id, p0.id],
      audienceAssignments: [{ planId: p1.id, audienceId: customAudienceId }, { planId: p0.id, audienceId: customAudienceId }],
    });
    assert.ok(reassigned.conflicts.some(item => item.planId === p0.id));
    const reP1 = reassigned.view.plans.find(plan => plan.id === p1.id)!;
    const customRecord = reassigned.view.audiences.custom.find(audience => audience.id === customAudienceId)!;
    assert.equal(reP1.audience.id, customAudienceId);
    assert.equal(reP1.audience.origin, 'custom');
    assert.equal(reP1.audience.source, 'custom');
    assert.equal(reP1.scene, customRecord.scene);
    assert.equal(reP1.painPoint, customRecord.painPoint);
    assert.equal(reP1.buyerQuestion, customRecord.buyerQuestion);
    assert.equal(reP1.angle, customRecord.angle);
    assert.equal(reP1.primaryPointId, 'f1');
    assert.deepEqual(reP1.candidates.map(candidate => candidate.materialCode), ['M84']);
    assert.deepEqual(clone(reassigned.view.plans.find(plan => plan.id === p0.id)!),
      clone(ordered.view.plans.find(plan => plan.id === p0.id)!), '锁定/人工修改项不被重排改写');
    assert.deepEqual(reassigned.view.plans.find(plan => plan.id === p2.id), ordered.view.plans.find(plan => plan.id === p2.id));

    // 人群资料不完整（缺场景/痛点/问题/角度）时，重排不允许只换称呼，给冲突且不改。
    const incomplete = store.createViralCustomAudience(db, 'p', batchId, {
      expectedRevision: reassigned.view.revision, name: '待补充人群',
    });
    const incompleteConflict = store.bulkViralTopicPlans(db, 'p', batchId, {
      expectedRevision: incomplete.view.revision, action: 'reassign_audiences', scope: 'planIds', planIds: [p2.id],
      audienceAssignments: [{ planId: p2.id, audienceId: incomplete.audience.id }],
    });
    assert.ok(incompleteConflict.conflicts.some(item => item.planId === p2.id && /缺少场景|痛点|买家问题|切入角度/.test(item.reason)));
    assert.equal(incompleteConflict.affectedPlanIds.length, 0);
    assert.deepEqual(incompleteConflict.view.plans.find(plan => plan.id === p2.id), incomplete.view.plans.find(plan => plan.id === p2.id));
    const droppedIncomplete = store.deleteViralCustomAudience(db, 'p', batchId, {
      expectedRevision: incompleteConflict.view.revision, audienceId: incomplete.audience.id,
    });
    assert.equal(droppedIncomplete.removedFromAssigned, false);

    // 修改自定义人群：只影响引用它的选题（标记待核对、保留快照），其他选题不变。
    const updatedAudience = store.updateViralCustomAudience(db, 'p', batchId, {
      expectedRevision: droppedIncomplete.view.revision, audienceId: customAudienceId,
      patch: { scene: '衣柜门只能半开，床边再加柜子更挡路', painPoint: '柜门开合受限，床边更难放下收纳' },
    });
    const p1AfterAudienceUpdate = updatedAudience.view.plans.find(plan => plan.id === p1.id)!;
    assert.equal(p1AfterAudienceUpdate.scene, customRecord.scene, '已有计划保留创建时快照，不静默改写');
    assert.match(p1AfterAudienceUpdate.staleReasons.join('；'), /人群资料已更新/);
    assert.ok(updatedAudience.impact.affectedPlanIds.includes(p1.id));
    assert.deepEqual(clone(updatedAudience.view.plans.find(plan => plan.id === p0.id)!),
      clone(droppedIncomplete.view.plans.find(plan => plan.id === p0.id)!));
    assert.deepEqual(clone(updatedAudience.view.plans.find(plan => plan.id === p2.id)!),
      clone(droppedIncomplete.view.plans.find(plan => plan.id === p2.id)!));

    // 删除自定义人群：只影响引用的选题（保留快照并标已删除）与指定集合，其他选题/候选不变。
    const beforeAudienceDelete = updatedAudience.view;
    const deleteCustom = store.deleteViralCustomAudience(db, 'p', batchId, {
      expectedRevision: beforeAudienceDelete.revision, audienceId: customAudienceId,
    });
    assert.equal(deleteCustom.removedFromAssigned, true);
    assert.equal(deleteCustom.view.audiences.custom.some(audience => audience.id === customAudienceId), false);
    const p1AfterAudienceDelete = deleteCustom.view.plans.find(plan => plan.id === p1.id)!;
    assert.match(p1AfterAudienceDelete.staleReasons.join('；'), /已删除|删除/);
    assert.deepEqual(p1AfterAudienceDelete.candidates, p1AfterAudienceUpdate.candidates);
    assert.deepEqual(clone(deleteCustom.view.plans.find(plan => plan.id === p0.id)!),
      clone(beforeAudienceDelete.plans.find(plan => plan.id === p0.id)!));
    assert.deepEqual(clone(deleteCustom.view.plans.find(plan => plan.id === p2.id)!),
      clone(beforeAudienceDelete.plans.find(plan => plan.id === p2.id)!));

    // 双窗口：同一期望修订的两个修改，先成功，后者 409 conflict 且不改当前。
    const baseRev = deleteCustom.view.revision;
    const winA = store.updateViralTopicPlanSettings(db, 'p', batchId, {
      expectedRevision: baseRev, patch: { copies: 1 },
    });
    assert.equal(winA.view.settings.copies, 1);
    assertConflict(() => store.updateViralTopicPlanSettings(db, 'p', batchId, {
      expectedRevision: baseRev, patch: { copies: 3 },
    }), /当前修订/);
    assert.equal(store.readViralTopicPlanView(db, 'p', batchId).settings.copies, 1);
    console.log('section 6 ok');
  }

  // =========================================================================
  // 7. 10 的只读写稿快照、重开/备份还原、取消/失败续做/过期回包/租约中断、失效范围
  // =========================================================================
  {
    const goodReply = {
      audiences: [okAudience('a1', '亲子共读家庭', '孩子刚睡着，家长手里还拿着绘本', '起身收书怕惊动孩子', '孩子刚睡着，手里的绘本怎么就近收好？', '从合上书和放回床头切入')],
      plans: [basePlan({
        audienceKey: 'a1', scene: '孩子刚睡着，家长手里还拿着绘本', painPoint: '起身收书怕惊动孩子',
        buyerQuestion: '孩子刚睡着，手里的绘本怎么就近收好？', angle: '从合上书和放回床头切入',
      })],
    };
    const mainNow = store.readViralTopicPlanView(db, 'p', batchId);
    const livePlan = mainNow.plans.find(plan => plan.source === 'ai' && plan.candidates.some(candidate => candidate.materialCode === 'M84'))!;
    const snapshot = store.readViralTopicPlanWriteSnapshot(db, 'p', batchId, livePlan.id);
    assert.equal(snapshot.frozen, true);
    assert.equal(snapshot.plan.id, livePlan.id);
    assert.deepEqual(snapshot.facts, livePlan.selectedFacts);
    assert.deepEqual(snapshot.candidates, livePlan.candidates);
    assert.equal(snapshot.platform, livePlan.platform);
    assert.equal(snapshot.voiceMode, livePlan.voiceMode);
    assert.ok(snapshot.voiceModeLabel === '原声＋配音' || snapshot.voiceModeLabel === '统一配音');
    assert.equal(snapshot.template.entryId, livePlan.template.entryId);
    assert.equal(snapshot.audience.id, livePlan.audience.id);
    assert.throws(() => store.readViralTopicPlanWriteSnapshot(db, 'p', batchId, 'tp-missing'),
      (error: unknown) => error instanceof BatchDomainError && error.code === 'not_found');
    // 只读快照和读视图不写库、不改修订
    assert.equal(store.readViralTopicPlanView(db, 'p', batchId).revision, mainNow.revision);

    // 重开数据库连接：已保存计划/事实引用/候选/设置原样恢复。
    const reopened = new Database(dbPath);
    try {
      const reopenedView = store.readViralTopicPlanView(reopened, 'p', batchId);
      assert.equal(reopenedView.revision, mainNow.revision);
      assert.deepEqual(reopenedView.plans, mainNow.plans);
      assert.deepEqual(reopenedView.settings, mainNow.settings);
      assert.deepEqual(reopenedView.audiences.all, mainNow.audiences.all);
    } finally {
      reopened.close();
    }
    // SQLite 在线备份还原后仍可追溯到事实引用、画面依据与候选。
    const backupPath = path.join(root, 'topic-backup.db');
    await db.backup(backupPath);
    const restored = new Database(backupPath);
    try {
      const restoredView = store.readViralTopicPlanView(restored, 'p', batchId);
      assert.equal(restoredView.revision, mainNow.revision);
      assert.deepEqual(restoredView.plans, mainNow.plans);
      for (const plan of restoredView.plans.filter(item => item.candidates.length)) {
        assert.equal(plan.selectedFacts.length > 0, true);
        assert.equal(plan.candidates[0]!.evidenceTimesUs.length, plan.candidates[0]!.evidenceFrames.length);
        assert.ok(plan.candidates[0]!.bindingId);
      }
    } finally {
      restored.close();
    }

    // 新批次：取消正在生成的建议 → 不丢已有计划/手改；随后显式重试成功。
    const cb = await makePutBatch('取消');
    let cbView = store.readViralTopicPlanView(db, 'p', cb.batchId);
    cbView = store.updateViralTopicPlanSettings(db, 'p', cb.batchId, {
      expectedRevision: cbView.revision,
      patch: { platformCounts: { 淘宝信息流: 1, 抖音: 0, 小红书: 0, 详情页: 0 } },
    }).view;
    let startedResolve!: () => void;
    const started = new Promise<void>(resolve => { startedResolve = resolve; });
    let aborted = false;
    const hangingModel = makeTextModel((_payload, _index, input) => new Promise((_resolve, reject) => {
      startedResolve();
      const onAbort = () => { aborted = true; reject(new Error('aborted by cancel')); };
      if (input.signal.aborted) onAbort(); else input.signal.addEventListener('abort', onAbort, { once: true });
    }));
    const pending = store.generateViralTopicSuggestions(db, 'p', cb.batchId, { expectedRevision: cbView.revision }, hangingModel.model);
    await started;
    const runningView = store.readViralTopicPlanView(db, 'p', cb.batchId);
    assert.equal(runningView.suggestionRun?.state, 'running');
    assert.equal(runningView.suggestionRun?.effectiveState, 'running');
    assert.equal(runningView.suggestionRun?.progress.requestedTotal, 1);
    const cancelled = store.cancelViralTopicSuggestionRun(db, 'p', cb.batchId, {
      expectedRevision: runningView.revision, runId: runningView.suggestionRun!.id,
    });
    assert.equal(cancelled.cancelled, true);
    assert.equal(cancelled.view.suggestionRun?.state, 'cancelled');
    const cancelledOutcome = await pending;
    assert.equal(aborted, true, '取消必须中断在飞模型调用');
    assert.equal(cancelledOutcome.run?.state ?? cancelledOutcome.view.suggestionRun?.state, 'cancelled');
    assert.equal(cancelledOutcome.view.plans.length, 0);
    // 取消后可重试（新模型调用，不因取消结果写假计划）。
    const cancelRetryModel = makeTextModel(() => goodReply);
    const cancelledView = store.readViralTopicPlanView(db, 'p', cb.batchId);
    const cancelRetry = await store.generateViralTopicSuggestions(db, 'p', cb.batchId, {
      expectedRevision: cancelledView.revision, retry: true,
    }, cancelRetryModel.model);
    assert.equal(cancelRetryModel.calls.length, 1);
    assert.equal(cancelRetry.run?.state, 'completed');
    assert.equal(cancelRetry.view.plans.length, 1);

    // 失败续做：模型报错 → failed + 原因；已有计划保留；显式重试成功。
    const fb = await makePutBatch('失败续做');
    let fbView = store.readViralTopicPlanView(db, 'p', fb.batchId);
    fbView = store.updateViralTopicPlanSettings(db, 'p', fb.batchId, {
      expectedRevision: fbView.revision,
      patch: { platformCounts: { 淘宝信息流: 1, 抖音: 0, 小红书: 0, 详情页: 0 } },
    }).view;
    const failingModel = makeTextModel(() => { throw new Error('上游网络超时 fixture'); });
    const failOutcome = await store.generateViralTopicSuggestions(db, 'p', fb.batchId, { expectedRevision: fbView.revision }, failingModel.model);
    assert.equal(failOutcome.run?.state, 'failed');
    assert.match(failOutcome.message ?? '', /生成选题建议失败|上游网络超时/);
    assert.equal(failOutcome.view.plans.length, 0);
    const resumeModel = makeTextModel(() => goodReply);
    const fbAfterFail = store.readViralTopicPlanView(db, 'p', fb.batchId);
    const resumed = await store.generateViralTopicSuggestions(db, 'p', fb.batchId, { expectedRevision: fbAfterFail.revision }, resumeModel.model);
    assert.equal(resumeModel.calls.length, 1);
    assert.equal(resumed.run?.state, 'completed');
    assert.equal(resumed.view.plans.length, 1);

    // 迟到/过期回包：生成进行期间另一窗口改了设置 → 结果丢弃、不写当前计划、不覆盖新设置。
    const sb = await makePutBatch('过期回包');
    let sbView = store.readViralTopicPlanView(db, 'p', sb.batchId);
    sbView = store.updateViralTopicPlanSettings(db, 'p', sb.batchId, {
      expectedRevision: sbView.revision,
      patch: { platformCounts: { 淘宝信息流: 1, 抖音: 0, 小红书: 0, 详情页: 0 } },
    }).view;
    let releaseStale!: () => void;
    const staleGate = new Promise<void>(resolve => { releaseStale = resolve; });
    let staleStartedResolve!: () => void;
    const staleStarted = new Promise<void>(resolve => { staleStartedResolve = resolve; });
    const staleModel = makeTextModel(async () => { staleStartedResolve(); await staleGate; return goodReply; });
    const stalePending = store.generateViralTopicSuggestions(db, 'p', sb.batchId, { expectedRevision: sbView.revision }, staleModel.model);
    await staleStarted;
    const midView = store.readViralTopicPlanView(db, 'p', sb.batchId);
    const midChange = store.updateViralTopicPlanSettings(db, 'p', sb.batchId, {
      expectedRevision: midView.revision, patch: { copies: 2 },
    });
    assert.equal(midChange.view.settings.copies, 2);
    releaseStale();
    const staleOutcome = await stalePending;
    assert.equal(staleModel.calls.length, 1);
    assert.equal(staleOutcome.stale, true);
    assert.equal(staleOutcome.view.plans.length, 0, '过期回包不可写当前计划');
    assert.equal(staleOutcome.view.settings.copies, 2, '其他窗口修改保留');
    assert.match(staleOutcome.message ?? '', /过期|丢弃/);

    // 运行中断（租约过期）：只读状态表面可恢复原因，已有计划保留；显式重试重新开始。
    const lb = await makePutBatch('租约中断');
    let lbView = store.readViralTopicPlanView(db, 'p', lb.batchId);
    lbView = store.updateViralTopicPlanSettings(db, 'p', lb.batchId, {
      expectedRevision: lbView.revision,
      patch: { platformCounts: { 淘宝信息流: 1, 抖音: 0, 小红书: 0, 详情页: 0 } },
    }).view;
    let leaseStartedResolve!: () => void;
    const leaseStarted = new Promise<void>(resolve => { leaseStartedResolve = resolve; });
    const leaseModel = makeTextModel((_payload, _index, input) => new Promise((_resolve, reject) => {
      leaseStartedResolve();
      input.signal.addEventListener('abort', () => reject(new Error('aborted after lease test')), { once: true });
    }));
    const leasePending = store.generateViralTopicSuggestions(db, 'p', lb.batchId, { expectedRevision: lbView.revision }, leaseModel.model);
    await leaseStarted;
    store.readViralTopicPlanView(db, 'p', lb.batchId);
    const leaseRow = db.prepare('SELECT documentJson, revision FROM live_mixcut_viral_topic_plans WHERE projectId=? AND batchId=?')
      .get('p', lb.batchId) as { documentJson: string; revision: number };
    const leaseDoc = JSON.parse(leaseRow.documentJson) as { suggestionRun: { leaseExpiresAt: string } };
    leaseDoc.suggestionRun.leaseExpiresAt = new Date(Date.now() - 5_000).toISOString();
    db.prepare('UPDATE live_mixcut_viral_topic_plans SET documentJson=? WHERE projectId=? AND batchId=?')
      .run(JSON.stringify(leaseDoc), 'p', lb.batchId);
    const interruptedView = store.readViralTopicPlanView(db, 'p', lb.batchId);
    assert.equal(interruptedView.suggestionRun?.interrupted, true);
    assert.equal(interruptedView.suggestionRun?.effectiveState, 'failed');
    assert.equal(interruptedView.suggestionRun?.recoverable, true);
    assert.match(interruptedView.suggestionRun?.message ?? '', /中断|保留/);
    const afterInterrupted = store.cancelViralTopicSuggestionRun(db, 'p', lb.batchId, {
      expectedRevision: interruptedView.revision, runId: interruptedView.suggestionRun!.id,
    });
    await leasePending.catch(() => undefined);
    assert.equal(afterInterrupted.cancelled, true);
    const leaseRetryModel = makeTextModel(() => goodReply);
    const lbRetryView = store.readViralTopicPlanView(db, 'p', lb.batchId);
    const leaseRetry = await store.generateViralTopicSuggestions(db, 'p', lb.batchId, {
      expectedRevision: lbRetryView.revision, retry: true,
    }, leaseRetryModel.model);
    assert.equal(leaseRetryModel.calls.length, 1);
    assert.equal(leaseRetry.run?.state, 'completed');
    assert.equal(leaseRetry.view.plans.length, 1);

    // 取消勾选事实：旧计划/冻结引用保留，但标出过期原因；不重读素材、不改写历史快照。
    const mainBeforeUncheck = store.readViralTopicPlanView(db, 'p', batchId);
    db.prepare('UPDATE live_mixcut_viral_selling_points SET checked=0 WHERE id=? AND libraryId=?').run('f1', LIB.libraryId);
    const afterUncheck = store.readViralTopicPlanView(db, 'p', batchId);
    assert.equal(afterUncheck.inputs.checkedFactIds.includes('f1'), false);
    for (const plan of mainBeforeUncheck.plans) {
      const next = afterUncheck.plans.find(item => item.id === plan.id)!;
      assert.equal(next.stale, true);
      assert.match(next.staleReasons.join('；'), /取消勾选|不在当前卖点库版本/);
      assert.deepEqual(next.selectedFacts, plan.selectedFacts, '已有计划的事实引用快照保留');
      assert.deepEqual(next.candidates, plan.candidates, '旧候选快照保留');
    }
    db.prepare('UPDATE live_mixcut_viral_selling_points SET checked=1 WHERE id=? AND libraryId=?').run('f1', LIB.libraryId);
    const afterRecheck = store.readViralTopicPlanView(db, 'p', batchId);
    assert.ok(afterRecheck.plans.every(plan => !plan.staleReasons.some(reason => /取消勾选|不在当前卖点库版本/.test(reason))));

    // 追加了未做当前版本证据的新素材：对照回到待对照、旧候选快照保留、不伪造可用。
    const vb2 = await makePutBatch('追加素材');
    let vb2View = store.readViralTopicPlanView(db, 'p', vb2.batchId);
    vb2View = store.updateViralTopicPlanSettings(db, 'p', vb2.batchId, {
      expectedRevision: vb2View.revision,
      patch: { platformCounts: { 淘宝信息流: 1, 抖音: 0, 小红书: 0, 详情页: 0 } },
    }).view;
    const vb2GenModel = makeTextModel(() => goodReply);
    const vb2Gen = await store.generateViralTopicSuggestions(db, 'p', vb2.batchId, { expectedRevision: vb2View.revision }, vb2GenModel.model);
    assert.equal(vb2Gen.run?.state, 'completed');
    const beforeAdd = store.readViralTopicPlanView(db, 'p', vb2.batchId);
    assert.equal(beforeAdd.plans.length, 1);
    assert.equal(beforeAdd.inputs.comparisonStatus, 'complete');
    const addedAssetBind = bind(vb2.batchId, await asset('m86'), 'M86', '全平台');
    saveAnalysisFor(addedAssetBind, '新加未对照素材');
    const pendingView = store.readViralTopicPlanView(db, 'p', vb2.batchId);
    assert.equal(pendingView.inputs.comparisonStatus, 'pending');
    assert.equal(pendingView.plans.length, 1);
    assert.equal(pendingView.plans[0]!.stale, true, '新增素材后旧计划标出过期/待复核');
    assert.ok(pendingView.plans[0]!.staleReasons.some(reason => /素材版本|对照|证据/.test(reason)));
    assert.deepEqual(pendingView.plans[0]!.candidates, beforeAdd.plans[0]!.candidates, '旧候选快照保留不伪造新候选');

    // 老任务没有详情页/卖点库：只读可打开，不阻塞旧导入脚本/手动路径；生成给可操作原因且不调模型。
    seedLiveMixcutProjects(options, ['old']);
    db.prepare("UPDATE live_mixcut_projects SET productName='旧批次产品' WHERE id='old'").run();
    const oldBatch = createBatchProduction(db, 'old', '旧批次-无详情页', undefined, { planningMode: 'formula' });
    const oldView = store.readViralTopicPlanView(db, 'old', oldBatch);
    assert.equal(oldView.revision, 0);
    assert.equal(oldView.plans.length, 0);
    assert.ok(oldView.gaps.some(gap => gap.code === 'no_selling_point_library' && gap.severity === 'blocking'));
    assert.equal(oldView.readiness.canGenerate, false);
    const oldFake = makeTextModel(() => threeAudienceReply);
    let oldConflict = '';
    try {
      await store.generateViralTopicSuggestions(db, 'old', oldBatch, { expectedRevision: 0 }, oldFake.model);
    } catch (error) {
      assert.ok(error instanceof BatchDomainError && error.code === 'conflict');
      oldConflict = error.message;
    }
    assert.match(oldConflict, /卖点库|详情页|手动脚本/);
    assert.equal(oldFake.calls.length, 0, '无可用卖点时不得调用模型');
    assert.equal(store.readViralTopicPlanView(db, 'old', oldBatch).revision, 0);

    // 全流程后商品事实、卖点库报告与基础画面分析字节级未变。
    assert.equal(JSON.stringify(db.prepare('SELECT id,title,factText,detail,evidence,limitsJson,checked FROM live_mixcut_viral_selling_points ORDER BY id').all()), factRowsBefore);
    assert.equal((db.prepare('SELECT reportJson FROM live_mixcut_viral_selling_point_libraries WHERE id=?').get(LIB.libraryId) as { reportJson: string }).reportJson, reportBefore);
    // 测试自己为「追加未对照素材」新增了 M86 的分析行；核对变更前已存在的每条分析/证据/基础观察原样未变。
    const finalAnalyses = new Map((db.prepare('SELECT contentFingerprint, analysisJson FROM live_mixcut_formula_material_analysis').all() as Array<{ contentFingerprint: string; analysisJson: string }>)
      .map(row => [row.contentFingerprint, row.analysisJson]));
    for (const row of JSON.parse(analysisBefore) as Array<{ contentFingerprint: string; analysisJson: string }>) {
      assert.equal(finalAnalyses.get(row.contentFingerprint), row.analysisJson, `既有素材分析/03 证据不被选题模块改写：${row.contentFingerprint.slice(0, 18)}`);
    }
    console.log('section 7 ok');
  }
} finally {
  try { db.close(); } catch { /* ignore */ }
  fs.rmSync(root, { recursive: true, force: true });
}
