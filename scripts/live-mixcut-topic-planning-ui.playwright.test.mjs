// 工单 09 聚焦验收：生成建议入口 + 三栏选题策划 UI（只消费 t08 真实接口；不生成正文/不写稿/不调真实模型）。
// 隔离临时数据根 + 合成短视频 + 固定假文本模型 HTTP 夹具（可闸门挂起/取消/失败重试）+ 真实 SQLite。
// 覆盖：挂载/切页/刷新 0 生成；设置 PATCH 读回；首次生成 POST/进度/取消/续做；三人群样例 + 缺镜不可用选题；
// 右侧仅策划与候选/依据链/无正文；写稿交接受控接口未绑定禁用、绑定后只传 id/修订；重排与锁定冲突；
// 右栏按条编辑（409 冲突保留草稿再保存）、新增/删除、步骤切换草稿保留；素材定位返回恢复选中/滚动/焦点；
// 自定义人群增改删（空白/重名/纯文本）、自动/指定/空集合；调整卖点 dialog 的影响与返回焦点；两视口无溢出。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chromium, expect } from '@playwright/test';
import ffmpeg from 'ffmpeg-static';
import { packagedChromium, stopTestServer } from './live-mixcut-playwright-runtime.mjs';

const buildRoot = path.resolve(process.env.LIVE_MIXCUT_TEST_BUILD_ROOT || '.');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'planning-ui09-'));
const evidence = path.resolve(process.env.TOPIC_PLANNING_UI_EVIDENCE || 'docs/verification/selling-point-summary-c/after-t09/e2e');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png']) fs.rmSync(path.join(evidence, name), { force: true });
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';

// ---------------------------------------------------------------------------
// 假文本模型 HTTP 夹具（仅测试；记录真实调用次数、可挂起/失败一次）
// ---------------------------------------------------------------------------
const fixtureCalls = [];
const fixtureErrors = [];
const state = { mode: 'success', hold: false, releaseHold: null, startedWaiters: [] };
const waiters = state.startedWaiters;

function waitForModelCall(count) {
  if (fixtureCalls.length >= count) return Promise.resolve();
  return new Promise(resolve => waiters.push({ count, resolve }));
}

const AUDIENCES = [
  { key: 'a1', name: '亲子共读家庭', scene: '孩子刚睡着，家长手里还拿着绘本', painPoint: '起身去书桌收书怕惊动孩子', buyerQuestion: '孩子刚睡着，手里的绘本怎么就近收好？', angle: '从合上书到放回床头的动作切入', reasoning: '依据床头置物事实与放入绘本的候选画面推测睡前收书场景' },
  { key: 'a2', name: '小卧室家庭', scene: '小卧室里衣柜紧挨床边，床边摆不下床头柜', painPoint: '多摆一个床头柜会挡衣柜门', buyerQuestion: '床边放不下柜子，睡前看的书该放哪儿？', angle: '从床边空间挤、讲清床头已有位置切入', reasoning: '依据床边空间与床头已有置物位置推测' },
  { key: 'a3', name: '睡前阅读者', scene: '每晚读几页就睡，书压在被子下，第二天难找', painPoint: '书压在被子下，明晚想续读翻半天', buyerQuestion: '书压在被子下，明晚怎么才能一眼找到继续读？', angle: '讲露出封面和伸手取书，不把取走画面当放回', reasoning: '依据床头可放绘本与取书动作的缺口推测' },
  { key: 'a4', name: '安全防护家庭', scene: '孩子在床边跑动玩耍，家长担心磕到边角', painPoint: '床沿边角硬，孩子跑动容易磕到', buyerQuestion: '孩子在床边玩耍，床沿防撞能做什么？', angle: '从孩子在床边跑动的日常场景讲床沿防撞', reasoning: '依据床沿防撞处理事实推测，但本批没有按压演示画面' },
];
function planDraft(audience, factId, extra = {}) {
  const byAudience = {
    a1: { howProductSolves: '床头置物板可以把绘本收在伸手可及的位置', benefit: '睡前少走一趟书桌，床边更利落' },
    a2: { howProductSolves: '床头置物板就在床头，绘本可以顺手放好', benefit: '床边少一个柜子，书有固定位置' },
    a3: { howProductSolves: '床头置物板在床头就能放绘本，不用下床找', benefit: '明晚继续读时不用翻被子找书' },
    a4: { howProductSolves: '床沿做了防撞处理', benefit: '床沿边缘有防撞处理' },
    b1: { howProductSolves: '床头置物板可以把绘本收在伸手可及的位置', benefit: '睡前少走一趟书桌，床边更利落' },
    b2: { howProductSolves: '床头置物板就在床头，绘本可以顺手放好', benefit: '床边少一个柜子，书有固定位置' },
    b3: { howProductSolves: '床头置物板可以把绘本收在伸手可及的位置', benefit: '睡前少走一趟书桌，床边更利落' },
    b4: { howProductSolves: '床头置物板就在床头，绘本可以顺手放好', benefit: '床边少一个柜子，书有固定位置' },
  }[audience.key];
  const realFactId = (seeded?.factIds ?? {})[factId] ?? factId;
  return {
    platform: '淘宝信息流', audienceKey: audience.key,
    scene: audience.scene, painPoint: audience.painPoint, buyerQuestion: audience.buyerQuestion, angle: audience.angle,
    primaryPointId: realFactId, auxiliaryPointIds: [], selectedFactIds: [realFactId],
    howProductSolves: byAudience.howProductSolves, benefit: byAudience.benefit,
    candidateMaterialCodes: [], uncertainties: [], ...extra,
  };
}
function modelReply(variant) {
  if (variant === 'retry') {
    // 显式替换未锁定 AI 选题时的第二批（与首批、人工稿都不同的场景/问题/角度）。
    const retryAudiences = [
      { key: 'b1', name: '周末大扫除家庭', scene: '周末大扫除后，绘本和遥控器散在床边', painPoint: '床头小物散乱，临时没处归置', buyerQuestion: '周末收拾卧室，床边散落的小物怎么归置？', angle: '从周末整理卧室的小物归位切入', reasoning: '依据床头置物事实与候选画面推测' },
      { key: 'b2', name: '合租小房间租客', scene: '合租房间只有一张床，床边没有多余台面', painPoint: '没有床头柜台面，手机和书只能放床上', buyerQuestion: '合租房放不下床头柜，睡前小物放哪儿？', angle: '从合租房间床侧空间紧切入', reasoning: '依据床头已有置物位置推测' },
      { key: 'b3', name: '夜读习惯者', scene: '关灯前习惯翻两页书，书签总是找不到', painPoint: '书签和书总滑进被窝，第二天难找', buyerQuestion: '床头没有抽屉，夜读的书签怎么收好？', angle: '从把书和书签放回床头固定位置切入', reasoning: '依据床头置物事实推测' },
      { key: 'b4', name: '有娃家庭', scene: '孩子睡前在床上翻绘本，家长怕书堆床沿掉落', painPoint: '睡前绘本堆床沿容易滑落', buyerQuestion: '睡前绘本不想堆床沿，床头怎么收？', angle: '从睡前亲子共读后的绘本收纳切入', reasoning: '依据床头置物事实与放入绘本候选画面推测' },
    ];
    return { audiences: retryAudiences, plans: retryAudiences.map(a => planDraft(a, 'f1')) };
  }
  return { audiences: AUDIENCES, plans: AUDIENCES.map(a => planDraft(a, a.key === 'a4' ? 'f5' : 'f1')) };
}

const fixture = http.createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    assert.equal(request.url, '/v1/chat/completions');
    const payload = JSON.parse(Buffer.concat(chunks));
    const content = payload.messages.find(message => message.role === 'user').content;
    const text = typeof content === 'string' ? content : content.find(part => part.type === 'text').text;
    const prompt = JSON.parse(text);
    assert.equal(prompt.task, 'plan_viral_topics', `未知文本模型任务：${prompt.task}`);
    fixtureCalls.push({
      task: prompt.task, audienceMode: prompt.audienceMode,
      platformRequests: prompt.platformRequests, facts: prompt.facts.map(fact => fact.id),
      existingPlans: prompt.existingPlans?.length ?? 0, variant: state.mode,
    });
    for (const waiter of [...waiters]) if (fixtureCalls.length >= waiter.count) { waiters.splice(waiters.indexOf(waiter), 1); waiter.resolve(); }
    if (state.hold) {
      await new Promise(resolve => {
        state.releaseHold = resolve;
        response.on('close', resolve);
      });
      state.releaseHold = null;
      if (response.destroyed || response.writableEnded) return;
    }
    if (state.mode === 'failOnce') {
      response.writeHead(500, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ error: { message: '假上游一次性失败' } }));
      return;
    }
    const answer = modelReply(state.mode === 'retry' ? 'retry' : 'success');
    response.writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }));
  } catch (error) {
    fixtureErrors.push(String(error));
    if (!response.destroyed && !response.writableEnded) {
      response.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: String(error) } }));
    }
  }
});
await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
const fixtureOrigin = `http://127.0.0.1:${fixture.address().port}`;
const socket = net.createServer();
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
const origin = `http://127.0.0.1:${port}`;

// ---------------------------------------------------------------------------
// 种子：真实 SQLite + 合成 3 段视频 + 03/04 证据 + 爆文模板；全局不硬编码任何产品/人群进生产代码。
// ---------------------------------------------------------------------------
function makeVideo(file, color, seconds = 3) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const made = spawnSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', `color=${color}:s=64x64:r=25:d=${seconds}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file], { encoding: 'utf8', timeout: 40_000 });
  assert.equal(made.status, 0, made.stderr);
  return file;
}

let seeded;
let seedDb;
try {
  const { getDb } = await import('../lib/db.ts');
  const db = seedDb = getDb();
  db.pragma('foreign_keys=ON');
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const readiness = await checkBatchProductionReadiness({ db, ...schemaUpgradeRuntimePaths(root) });
  assert.equal(readiness.available, true, `实拍混剪表结构未就绪：${JSON.stringify(readiness)}`);
  const { createLiveMixcutProject } = await import('../lib/live-mixcut/projects.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { saveFormulaMaterialAnalysis, saveFormulaMaterialSellingPointEvidence } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { VIDEO_ACTION_ANALYSIS_METHOD } = await import('../lib/media-core/adapters/video-analysis.ts');
  const {
    buildSellingPointVisionContext, MATERIAL_SELLING_POINT_VISION_METHOD,
    MATERIAL_SELLING_POINT_EVIDENCE_VERSION, MATERIAL_SELLING_POINT_EVIDENCE_SET_VERSION,
  } = await import('../lib/live-mixcut/formula/material-selling-point-evidence.ts');

  const project = createLiveMixcutProject(db, { storeCode: 'K店', productCode: 'PLAN09', editorName: '技术验收' });
  const batchId = project.batchId;
  db.prepare('UPDATE live_mixcut_projects SET productName=? WHERE id=?').run('XQ15A 云朵床', project.id);

  const inputDir = path.join(root, 'inputs');
  const register = async (fileName, color, sourcePath) => {
    const file = makeVideo(path.join(inputDir, fileName), color);
    const assetId = await registerManagedCopy(db, project.id, { sourcePath: file });
    const binding = registerFormulaAssetBinding(db, project.id, batchId, { assetId, sourcePath });
    return { assetId, binding };
  };
  const m01 = await register('m01.mp4', 'red', '素材/M01_床头置物演示_床头置物_全平台_单人出镜.mp4');
  const m02 = await register('m02.mp4', 'green', '素材/M02_床头木作展示_木作细节_全平台_无人出镜.mp4');
  const m03 = await register('m03.mp4', 'blue', '素材/M03_床沿防撞展示_安全防护_全平台_无人出镜.mp4');

  function saveAnalysis(fingerprint, description) {
    saveFormulaMaterialAnalysis(db, project.id, {
      contentFingerprint: fingerprint,
      analysis: {
        method: VIDEO_ACTION_ANALYSIS_METHOD, durationUs: 3_000_000, summary: description,
        sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [],
        usableRanges: [{ startUs: 600_000, endUs: 2_500_000, qualityScore: 0.9 }],
        scenes: [{ startUs: 0, endUs: 3_000_000, description, labels: [], qualityScore: 0.9 }],
      },
      provider: { id: 'fixture-vision', name: '假画面', model: 'fixture-vision' },
    });
  }
  saveAnalysis(m01.binding.contentFingerprint, '手把绘本放到床头置物板');
  saveAnalysis(m02.binding.contentFingerprint, '展示床头木纹与框架');
  saveAnalysis(m03.binding.contentFingerprint, '床沿静态展示');

  const libraryId = randomUUID();
  const factIds = { f1: randomUUID(), f2: randomUUID(), f3: randomUUID(), f4: randomUUID(), f5: randomUUID() };
  const limits = {
    f1: [{ kind: 'model', text: '仅适用云朵款' }], f2: [], f3: [],
    f4: [{ kind: 'spec', text: 'E0 级板材' }], f5: [],
  };
  const factMeta = {
    f1: { title: '床头置物', factText: '床头置物板可放绘本', detail: '床头置物板就在床头，绘本可以随手放好。', evidence: '床头置物板可放绘本，位置就在床头。', checked: 1, tile: 'tile_1', risk: 'low' },
    f2: { title: '胡桃楸木框架', factText: '床头框架采用胡桃楸木', detail: '床头框架采用胡桃楸木。', evidence: '床头框架采用胡桃楸木，木纹自然。', checked: 1, tile: 'tile_2', risk: 'low' },
    f3: { title: '抽屉收纳', factText: '床下抽屉可收纳衣物', detail: '床下抽屉可收纳衣物。', evidence: '床下抽屉可收纳衣物。', checked: 0, tile: 'tile_3', risk: 'low' },
    f4: { title: 'E0 级板材与规格资料', factText: '采用 E0 级板材', detail: 'E0 级板材，规格以详情页为准。', evidence: '采用 E0 级板材，宽 120 cm。', checked: 0, tile: 'tile_4', risk: 'low' },
    f5: { title: '床沿防撞', factText: '床沿做了防撞处理', detail: '床沿做了防撞处理。', evidence: '床沿做了防撞处理。', checked: 1, tile: 'tile_5', risk: 'low' },
  };
  const summary = {
    version: 'viral-selling-point-summary/1',
    productSummary: '这款床把床头置物、木作框架与床沿防撞做在一起，床头可以放绘本。',
    generatedAt: new Date().toISOString(), model: null,
    themes: [
      { id: 'th-bed', ordinal: 0, title: '床头能置物', detail: '床头置物板就在床头，可放绘本。', kind: 'core', factIds: [factIds.f1],
        visibleRequirements: [
          { id: 'req-put', text: '手从床头置物处放入绘本', factIds: [factIds.f1] },
          { id: 'req-take', text: '手从床头取走绘本', factIds: [factIds.f1] },
        ] },
      { id: 'th-wood', ordinal: 1, title: '胡桃楸木框架', detail: '床头框架采用胡桃楸木。', kind: 'core', factIds: [factIds.f2],
        visibleRequirements: [{ id: 'req-wood', text: '画面能看到床头木纹和框架', factIds: [factIds.f2] }] },
      { id: 'th-edge', ordinal: 2, title: '床沿防撞设计', detail: '床沿做了防撞处理。', kind: 'core', factIds: [factIds.f5],
        visibleRequirements: [{ id: 'req-edge', text: '手按压床沿展示防撞处理', factIds: [factIds.f5] }] },
      { id: 'th-info', ordinal: 3, title: '板材与规格资料', detail: 'E0 级板材，规格以详情页为准。', kind: 'info_only', factIds: [factIds.f4], visibleRequirements: [] },
    ],
  };
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO live_mixcut_viral_selling_point_libraries
    (id,projectId,revision,sourceFingerprint,modelJson,status,reportJson,createdAt) VALUES (?,?,?,?,?,?,?,?)`)
    .run(libraryId, project.id, 1, 'fixture-source-fp-1',
      JSON.stringify({ id: 'fixture-vision', name: '假卖点视觉', model: 'fixture-vision' }), 'ready',
      JSON.stringify({ sourceFingerprint: 'fixture-source-fp-1', summary,
        pointMeta: Object.fromEntries(Object.entries(factIds).map(([key, id]) => [id, {
          pageIndexes: [0], evidenceRefs: [{ pageIndex: 0, tileRef: factMeta[key].tile }],
          riskLevel: factMeta[key].risk, evidenceGate: 'passed',
        }])) }), now);
  const insertPoint = db.prepare(`INSERT INTO live_mixcut_viral_selling_points
    (id,libraryId,ordinal,title,factText,detail,evidence,limitsJson,checked,createdAt) VALUES (?,?,?,?,?,?,?,?,?,?)`);
  for (const [index, key] of ['f1', 'f2', 'f3', 'f4', 'f5'].entries()) {
    const meta = factMeta[key];
    insertPoint.run(factIds[key], libraryId, index, meta.title, meta.factText, meta.detail, meta.evidence,
      JSON.stringify(limits[key]), meta.checked, now);
  }

  // 模板库（tpl-a/tpl-b/tpl-dj 可用，tpl-off 停用）。
  db.prepare(`INSERT INTO live_mixcut_viral_template_libraries
    (id,revision,sourceFilename,sourceFingerprint,reportJson,importedAt) VALUES (?,?,?,?,?,?)`)
    .run('tpl-lib-1', 1, '模板夹具.xlsx', 'tpl-fixture-source', '{}', now);
  const insertTemplate = db.prepare(`INSERT INTO live_mixcut_viral_template_entries
    (id,libraryId,sourceRow,sourceTemplateId,scriptCode,category,subCategory,name,title,refText,
     structureText,structureSummary,status,disabled,createdAt) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  insertTemplate.run('tpl-a', 'tpl-lib-1', 1, 'tpl-src-1', 'J1', '床', '床头置物', '床边收纳开场', '床头放书的日常开场',
    '先问：睡前书往哪儿放？\n再说：床头能收好。\n结尾：看看详情。', '钩子>痛点>卖点>逼单', '先问再答', 'usable', 0, now);
  insertTemplate.run('tpl-b', 'tpl-lib-1', 2, 'tpl-src-2', 'J2', '床', '卧室空间', '小卧室也能放', '床边空间怎么省',
    '先说床边挤。\n再讲床头收纳。\n结尾：看看详情。', '痛点>卖点>逼单', '痛点先行', 'usable', 0, now);
  insertTemplate.run('tpl-dj', 'tpl-lib-1', 3, 'tpl-src-3', 'DJ1', '床', '抖音开场', '抖音床头收纳', '床头收纳一镜到底',
    '开头一句抓人。\n中间演示。\n结尾行动。', '钩子>卖点>逼单', '快节奏', 'usable', 0, now);
  insertTemplate.run('tpl-off', 'tpl-lib-1', 4, 'tpl-src-4', 'J3', '床', '停用模板', '已停用模板', '停用', '停用', '', '', 'usable', 0, now);
  db.prepare("UPDATE live_mixcut_viral_template_entries SET disabled=1 WHERE id='tpl-off'").run();

  const context = buildSellingPointVisionContext({ libraryId, libraryRevision: 1, summary });
  const frameTimesUs = [300_000, 600_000, 900_000, 1_200_000, 1_500_000, 1_800_000, 2_100_000, 2_400_000, 2_700_000, 3_000_000];
  const unsupported = (requirementId, reason) => {
    const req = context.requirements.find(item => item.id === requirementId);
    return { requirementId: req.id, themeId: req.themeId, requirementText: req.text, status: 'unsupported', seen: false,
      evidenceFrames: [], subject: null, part: null, direction: null, observedAction: null, result: null, reason, uncertainReasons: [] };
  };
  const supported = (requirementId, spec) => {
    const req = context.requirements.find(item => item.id === requirementId);
    return { requirementId: req.id, themeId: req.themeId, requirementText: req.text, status: 'supported', seen: true,
      evidenceFrames: spec.frames, subject: spec.subject, part: spec.part, direction: spec.direction,
      observedAction: spec.action, result: spec.result, reason: spec.reason, uncertainReasons: [] };
  };
  const evidenceSet = (assetCode, requirementBuilder) => ({
    version: MATERIAL_SELLING_POINT_EVIDENCE_SET_VERSION,
    entries: [{
      version: MATERIAL_SELLING_POINT_EVIDENCE_VERSION, method: MATERIAL_SELLING_POINT_VISION_METHOD,
      bindingKey: `seed-binding-${assetCode}`, libraryId, libraryRevision: 1,
      summaryVersion: context.summaryVersion, summaryFingerprint: context.summaryFingerprint,
      requirementsFingerprint: context.requirementsFingerprint,
      model: { providerId: 'fixture-vision', model: 'fixture-vision', configFingerprint: 'seed-config' },
      frameCount: frameTimesUs.length, frameTimesUs,
      requirements: context.requirements.map(requirement => requirementBuilder(requirement.id)),
      issues: [],
    }],
  });
  saveFormulaMaterialSellingPointEvidence(db, project.id, { contentFingerprint: m01.binding.contentFingerprint,
    set: evidenceSet('M01', id => id === 'req-put'
      ? supported(id, { frames: [3, 4], subject: '手', part: '床头置物板', direction: '放到床头', action: '把绘本放到床头置物板',
        result: '绘本落在置物板', reason: '看到手把绘本放到床头置物板' })
      : unsupported(id, '画面未显示该要求')) });
  saveFormulaMaterialSellingPointEvidence(db, project.id, { contentFingerprint: m02.binding.contentFingerprint,
    set: evidenceSet('M02', id => id === 'req-wood'
      ? supported(id, { frames: [3, 4], subject: '床头', part: '床头框架', direction: null, action: '展示床头木纹',
        result: '看到木纹和框架', reason: '画面能看到床头木纹和框架' })
      : unsupported(id, '画面未显示该要求')) });
  saveFormulaMaterialSellingPointEvidence(db, project.id, { contentFingerprint: m03.binding.contentFingerprint,
    set: evidenceSet('M03', id => unsupported(id, '画面未显示该要求')) });

  seeded = { project, batchId, libraryId, factIds, m01: m01.assetId, m02: m02.assetId, m03: m03.assetId, summary };
  db.close();
  seedDb = null;
} catch (error) {
  try { seedDb?.close(); } catch { /* 保留原始错误 */ }
  fixture.closeAllConnections();
  await new Promise(resolve => fixture.close(resolve));
  try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
  throw error;
}

let server;
let browser;
let page;
let logs = '';
const pageErrors = [];
const requests = [];
async function startServer() {
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(buildRoot, '.next/standalone'),
    env: { ...process.env, LIVE_MIXCUT_DATA_ROOT: root, CREATIVE_STUDIO_DATA_ROOT: root,
      HOSTNAME: '127.0.0.1', PORT: String(port), NEXT_TELEMETRY_DISABLED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`server exited ${server.exitCode}: ${logs}`);
    try { if ((await fetch(origin)).ok) return; } catch { /* starting */ }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error(`服务启动超时: ${logs}`);
}
async function apiJson(url, body, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(`${origin}${url}`, body === undefined ? undefined : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const value = await response.json().catch(() => ({}));
  assert(response.ok, `${method} ${url} → ${response.status}: ${JSON.stringify(value)}`);
  return value;
}

const p = seeded.project.id;
const b = seeded.batchId;
const fact = seeded.factIds;
const planBase = `/api/live-mixcut/viral/topic-plan?projectId=${encodeURIComponent(p)}&batchId=${encodeURIComponent(b)}`;
const readPlan = () => apiJson(planBase);
const postCount = () => requests.filter(item => item.method === 'POST' && item.path === '/api/live-mixcut/viral/topic-plan/suggestions').length;

try {
  await startServer();
  const provider = await apiJson('/api/providers/script', {
    name: '选题策划假模型', baseUrl: fixtureOrigin, apiKey: '{{SECRET_pln09fa}}', model: 'fixture-text', supportsVision: true,
  });
  browser = await chromium.launch({ headless: true, executablePath: packagedChromium });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => {
    try { requests.push({ method: request.method(), path: new URL(request.url()).pathname, url: request.url(), body: request.postData() }); } catch { /* ignore */ }
  });
  const taskUrl = `${origin}/live-mixcut/${p}`;
  await page.goto(taskUrl, { waitUntil: 'networkidle' });
  await page.getByRole('combobox', { name: 'AI 模型', exact: true }).selectOption(provider.id);
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
  const panel = page.getByTestId('topic-planning-panel');
  await expect(panel).toBeVisible({ timeout: 20_000 });
  await expect(panel.getByTestId('planning-empty-state')).toBeVisible();

  // A) 挂载/选择模型/切页：0 模型调用，0 生成 POST，0 计划/设置写入（只读 GET）。
  await page.waitForTimeout(500);
  assert.equal(fixtureCalls.length, 0, '挂载与选择模型不得调用模型');
  assert.equal(postCount(), 0, '挂载不得自动 POST 生成建议');
  assert.equal(requests.some(item => item.method !== 'GET' && item.path.includes('/viral/topic-plan')), false,
    `挂载不得写计划/设置：${JSON.stringify(requests.filter(item => item.method !== 'GET'))}`);
  const headerText = await panel.getByTestId('topic-planning-scope').innerText();
  assert.match(headerText, /卖点库第 1 版/);
  assert.match(headerText, /已勾选适用事实 3 项/);
  assert.match(headerText, /选题策划假模型/);
  const emptyScope = await panel.getByTestId('planning-empty-scope').innerText();
  assert.match(emptyScope, /卖点库第 1 版/);
  assert.match(emptyScope, /已勾选适用事实 3 项/);
  assert.match(emptyScope, /选题策划假模型/);
  await expect(panel.getByTestId('planning-suggest-action')).toBeVisible();
  assert.equal(await panel.getByTestId('planning-suggest-action').innerText(), '生成选题建议');
  // 旧路径仍在：卖点库/旧写稿面板/导入脚本表/手动添加脚本可见可及（不因新策划 UI 被删）。
  await expect(page.getByRole('radio', { name: '导入脚本表', exact: true })).toBeVisible();
  await expect(page.getByTestId('manual-script-open')).toBeVisible();
  await expect(page.getByTestId('selling-point-library')).toBeVisible();
  await expect(page.getByRole('button', { name: '生成脚本', exact: true })).toBeVisible();

  // B) 左栏设置 → PATCH 真实保存/读回：平台、计划条数、目标时长、份数、模板、声音方式。
  const left = panel.getByTestId('planning-column-settings');
  await left.getByTestId('planning-count-淘宝信息流').fill('4');
  await left.getByTestId('planning-duration-淘宝信息流').fill('45');
  await left.getByTestId('planning-copies').selectOption('2');
  await left.getByTestId('planning-template-淘宝信息流').selectOption('tpl-b');
  await left.getByTestId('planning-voice-mode').selectOption('narration');
  await expect(left.getByTestId('planning-settings-state')).toContainText('有未保存的设置改动');
  await left.getByTestId('planning-save-settings').click();
  await expect(panel.getByTestId('topic-planning-notice')).toContainText('设置已保存');
  let view = await readPlan();
  assert.deepEqual(view.settings.platformCounts, { 淘宝信息流: 4, 抖音: 0, 小红书: 0, 详情页: 0 });
  assert.equal(view.settings.copies, 2);
  assert.equal(view.settings.durations['淘宝信息流'], 45);
  assert.deepEqual(view.settings.templateEntryIdsByPlatform['淘宝信息流'], ['tpl-b']);
  assert.equal(view.settings.voiceMode, 'narration');
  assert.equal(view.counts.estimatedOutputs, 8, '预计产出 = 计划条数 4 × 每稿 2 份');
  assert.equal(view.revision, 1);
  const settingsPatch = requests.filter(item => item.method === 'PATCH' && item.path === '/api/live-mixcut/viral/topic-plan/settings').at(-1);
  assert(settingsPatch, '应有真实设置 PATCH');
  const settingsBody = JSON.parse(settingsPatch.body);
  assert.equal(settingsBody.expectedRevision, 0);
  assert.equal(settingsBody.patch.templateEntryIdsByPlatform['淘宝信息流'][0], 'tpl-b');
  assert.equal(settingsBody.patch.copies, 2);
  // 模板选择器在保存后仍列出全部平台可用模板（可改选）。
  await expect(left.getByTestId('planning-template-淘宝信息流')).toHaveValue('tpl-b');
  assert((await left.getByTestId('planning-template-淘宝信息流').locator('option').allInnerTexts()).join('|').includes('床边收纳开场'));

  // C) 首次生成：只有点击才 POST；挂起模型观察真实进度并取消；再显式继续生成。
  state.hold = true;
  const firstModelCall = waitForModelCall(1);
  await panel.getByTestId('planning-suggest-action').click();
  await firstModelCall;
  await expect.poll(() => postCount(), { timeout: 10_000 }).toBe(1);
  await expect(panel.getByTestId('planning-suggestion-run')).toBeVisible({ timeout: 10_000 });
  await expect.poll(async () => (await readPlan()).suggestionRun?.state ?? '', { timeout: 15_000 }).toBe('running');
  await expect.poll(async () => {
    const status = await apiJson(`/api/live-mixcut/viral/topic-plan/suggestions?projectId=${encodeURIComponent(p)}&batchId=${encodeURIComponent(b)}`);
    return status.suggestionRun?.progress?.phase;
  }, { timeout: 15_000 }).toBe('calling_model');
  await expect(panel.getByTestId('planning-run-phase')).toContainText('调用模型生成选题策划');
  await expect(panel.getByTestId('planning-run-counts')).toContainText('请求 4 条');
  assert.equal(await panel.getByTestId('plan-row-wrap-' + seeded.factIds.f1).count(), 0, '未完成前不得伪造计划');
  const suggestPost = requests.filter(item => item.method === 'POST' && item.path === '/api/live-mixcut/viral/topic-plan/suggestions').at(-1);
  const suggestBody = JSON.parse(suggestPost.body);
  assert.equal(suggestBody.providerId, provider.id);
  assert.equal(suggestBody.expectedRevision, 1);
  await page.screenshot({ path: path.join(evidence, '01-generating-progress.png') });
  await panel.getByTestId('planning-cancel-suggestions').click();
  await expect(panel.getByTestId('planning-suggestion-outcome')).toContainText(/已停止|已取消|停止/, { timeout: 20_000 });
  await expect.poll(async () => (await readPlan()).suggestionRun?.state ?? '', { timeout: 15_000 }).toBe('cancelled');
  assert.equal((await readPlan()).plans.length, 0, '取消不产生计划');
  await expect(panel.getByTestId('planning-suggest-action')).toHaveText('继续生成选题建议');
  assert.equal(fixtureCalls.length, 1, '取消未额外调用模型');
  state.hold = false;
  state.mode = 'success';
  await panel.getByTestId('planning-suggest-action').click();
  await expect(panel.getByTestId('plan-row-wrap-' + seeded.factIds.f1)).toHaveCount(0);
  await expect.poll(async () => (await readPlan()).plans.length, { timeout: 30_000 }).toBe(4);
  await expect(panel.getByTestId('planning-plan-list').getByRole('listitem')).toHaveCount(4);
  await expect(panel.getByTestId('planning-suggestion-outcome')).toContainText(/已生成 4 条|已生成 4 条选题建议/, { timeout: 15_000 });
  await expect(panel.getByTestId('planning-run-state')).toHaveText('已完成');
  assert.equal(fixtureCalls.length, 2, '取消后续做只再调用一次模型');
  view = await readPlan();
  assert.equal(view.revision > 1, true);
  assert.equal(view.plans.length, 4);
  assert.equal(view.suggestionRun.state, 'completed');
  assert.equal(view.suggestionRun.counts.acceptedNew, 4);
  assert.deepEqual(view.suggestionRun.snapshot.toGenerateByPlatform['淘宝信息流'], 4);
  const [p1, p2, p3, p4] = view.plans;
  assert([p1.id, p2.id, p3.id, p4.id].every(Boolean));
  assert.match(p1.buyerQuestion, /绘本怎么就近收好/);
  assert.match(p2.buyerQuestion, /床边放不下柜子/);
  assert.match(p3.buyerQuestion, /明晚怎么才能一眼找到/);
  assert.match(p4.buyerQuestion, /床沿防撞/);
  assert.equal(new Set(view.plans.map(plan => `${plan.scene}|${plan.painPoint}|${plan.buyerQuestion}|${plan.angle}`)).size, 4, '四条计划场景/痛点/问题/角度真正不同');
  assert.deepEqual(view.plans.slice(0, 3).map(plan => plan.evidenceStatus), ['available', 'available', 'available']);
  assert.equal(p4.evidenceStatus, 'unavailable', '床沿防撞无按压/演示候选 → 不可用/缺镜');
  const promptCall = fixtureCalls[1];
  assert(promptCall.facts.includes(fact.f1) && promptCall.facts.includes(fact.f5), '提示词带入已勾选适用事实');
  assert.equal(promptCall.facts.includes(fact.f3), false, '未勾选事实不进入生成');
  assert.equal(promptCall.facts.includes(fact.f4), false, '未勾选仅资料不进入生成');

  // 列表/右栏：三条同一床头置物主卖点按人群区分；不可用条目标原因；右侧仅策划与候选、无正文。
  for (const [index, plan] of view.plans.entries()) {
    await expect(panel.getByTestId(`plan-row-${plan.id}`)).toContainText(`#${index + 1}`);
    await expect(panel.getByTestId(`plan-row-audience-${plan.id}`)).toContainText('AI 自动分配（创作假设）');
  }
  await expect(panel.getByTestId('planning-counts')).toContainText('共 4 条选题');
  await expect(panel.getByTestId('planning-counts')).toContainText('已就绪 4 条');
  await expect(panel.getByTestId(`plan-row-readiness-${p1.id}`)).toHaveText('已就绪（有实拍候选）');
  await expect(panel.getByTestId(`plan-row-readiness-${p4.id}`)).toHaveText('可写（仅文字依据，无实拍演示）');
  await expect(panel.getByTestId(`plan-row-reasons-${p4.id}`)).toContainText(/缺镜|按压|没有/);
  await panel.getByTestId(`plan-row-${p1.id}`).click();
  const detail = panel.getByTestId('planning-detail');
  await expect(detail).toBeVisible();
  await expect(panel.getByTestId('planning-detail-question')).toHaveText(p1.buyerQuestion);
  await expect(panel.getByTestId('planning-detail-audience')).toContainText('亲子共读家庭');
  await expect(panel.getByTestId('planning-detail-audience')).toContainText('AI 自动分配（创作假设）');
  await expect(panel.getByTestId('planning-detail-primary')).toContainText('床头置物');
  await expect(panel.getByTestId(`planning-fact-${fact.f1}`)).toContainText('床头置物板可放绘本');
  await expect(panel.getByTestId(`planning-fact-${fact.f1}`)).toContainText('商品原文依据');
  await expect(panel.getByTestId(`planning-fact-${fact.f1}`)).toContainText('仅适用云朵款');
  await expect(panel.getByTestId(`planning-fact-${fact.f1}`)).toContainText('详情页位置');
  await expect(panel.getByTestId('planning-audience-basis')).toContainText('商品原文事实');
  await expect(panel.getByTestId('planning-audience-basis')).toContainText('卖点');
  await expect(panel.getByTestId('planning-audience-basis')).toContainText('实拍依据');
  await expect(panel.getByTestId('planning-audience-basis')).toContainText('推测');
  await expect(panel.getByTestId('planning-audience-basis')).toContainText('不确定');
  await expect(panel.getByTestId('planning-audience-basis')).toContainText('不代表真实消费者调研');
  const candidate = panel.getByTestId('planning-candidate-M01-0');
  await expect(candidate).toContainText('已验证候选');
  await expect(candidate).toContainText('图3');
  await expect(candidate).toContainText('图4');
  await expect(candidate).toContainText('0.9s');
  await expect(candidate).toContainText('1.2s');
  await expect(candidate).toContainText('放到床头');
  await expect(candidate).toContainText('把绘本放到床头置物板');
  await expect(panel.getByTestId('planning-footage-gaps')).toContainText('手从床头取走绘本');
  await expect(panel.getByTestId('planning-boundary')).toContainText('已有候选画面');
  await expect(panel.getByTestId('planning-source-version')).toBeVisible();
  const rightText = await panel.getByTestId('planning-right-scroll').innerText();
  for (const forbidden of ['脚本正文', '逐字稿', '编号公式', '【M01】', '完整文案']) assert.equal(rightText.includes(forbidden), false, `右侧不应出现正文/公式：${forbidden}`);
  assert.equal(await panel.locator('video').count(), 0, '策划页不伪造播放入口');
  assert.equal(await page.getByTestId('draft-fulltext').count(), 0, '准备脚本阶段不展示完整新稿');

  // 缺镜但已核验文字事实可用（p4）：右栏明确「仅文字依据、无实拍演示」原因；可写；不提供候选、不冒充演示。
  await panel.getByTestId(`plan-row-${p4.id}`).click();
  await expect(panel.getByTestId('planning-detail-blocked-reason')).toHaveCount(0);
  await expect(panel.getByTestId('planning-detail-text-only-note')).toBeVisible();
  await expect(panel.getByTestId('planning-detail-text-only-note')).toContainText(/仅文字依据|无实拍演示/);
  await expect(panel.getByTestId('planning-detail-text-only-note')).toContainText(/缺镜|按压|没有/);
  await expect(panel.getByTestId('planning-candidates-empty')).toContainText(/暂无已验证候选镜头|补拍|文字/);
  assert.equal(await panel.getByTestId('planning-candidate-M03-0').count(), 0, '未验证/缺镜不提供候选');
  // 工单 10 已把真实写稿入口绑定到 09 的「AI 写脚本」：全部就绪范围下按钮可用；
  // 选中缺镜但仅文字依据可写的计划（selected 范围）同样可写，提示里标明无实拍演示。
  await expect(panel.getByTestId('planning-write-hint')).toContainText('已绑定');
  await expect(panel.getByTestId('planning-write-script')).toBeEnabled();
  await panel.getByTestId('planning-write-scope').selectOption('selected');
  await expect(panel.getByTestId('planning-write-script')).toBeEnabled();
  await expect(panel.getByTestId('planning-write-hint')).toContainText('仅文字依据 1 条');
  await panel.getByTestId('planning-write-scope').selectOption('ready');

  // AI 写脚本：受控桥接处理器（window 事件）可覆盖默认入口；点击只交接已就绪计划 id/修订，不出正文/不显示假进度。
  await expect(panel.getByTestId('planning-write-hint')).toContainText('4 条已就绪计划');
  await expect(panel.getByTestId('planning-write-hint')).toContainText('其中仅文字依据 1 条');
  const callsBeforeHandoff = fixtureCalls.length;
  const writesBeforeHandoff = requests.filter(item => item.method !== 'GET' && (item.path.includes('/write-runs') || item.path.includes('/viral/review') || item.path.includes('/formula/generation'))).length;
  await page.evaluate(({ projectId, batchId }) => {
    window.__topicWriteRequests = [];
    window.dispatchEvent(new CustomEvent('live-mixcut:topic-write-bridge', {
      detail: { projectId, batchId, handler: request => { window.__topicWriteRequests.push(request); } },
    }));
  }, { projectId: p, batchId: b });
  await expect(panel.getByTestId('planning-write-hint')).toContainText('已绑定');
  await expect(panel.getByTestId('planning-write-script')).toBeEnabled();
  await panel.getByTestId('planning-write-script').click();
  await expect(panel.getByTestId('planning-write-notice')).toContainText('交接给写稿入口');
  const handed = await page.evaluate(() => window.__topicWriteRequests.slice());
  assert.equal(handed.length, 1, '点击只交接一次');
  assert.equal(handed[0].kind, 'viral-topic-write-request');
  assert.equal(handed[0].revision, view.revision);
  assert.equal(handed[0].projectId, p);
  assert.equal(handed[0].batchId, b);
  assert.deepEqual(handed[0].planIds, [p1.id, p2.id, p3.id, p4.id], '交接全部已就绪计划（含缺镜但仅文字依据可写的 p4）');
  assert.equal(handed[0].plans[0].readiness, 'ready');
  const handedP4 = handed[0].plans.find(plan => plan.planId === p4.id);
  assert.equal(handedP4.readiness, 'text_only', 'p4 以仅文字依据交接');
  assert.equal(handedP4.evidenceStatus, 'unavailable', '保留真实画面证据状态（缺镜），不伪造成有镜头');
  assert.equal('bodyText' in handed[0].plans[0], false, '交接请求不含正文');
  assert.equal(JSON.stringify(handed[0]).includes('bodyText'), false);
  assert.equal(fixtureCalls.length, callsBeforeHandoff, '写稿交接不得调用策划模型');
  assert.equal(requests.filter(item => item.method !== 'GET' && (item.path.includes('/write-runs') || item.path.includes('/viral/review') || item.path.includes('/formula/generation'))).length, writesBeforeHandoff, '不得假装已写稿/已生成');
  await page.screenshot({ path: path.join(evidence, '02-planning-three-columns.png') });

  // 刷新/切页恢复已有建议：不自动重复生成。
  const postsBeforeReload = postCount();
  const callsBeforeReload = fixtureCalls.length;
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
  await expect(page.getByTestId('topic-planning-panel')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('planning-plan-list').getByRole('listitem')).toHaveCount(4);
  await expect(page.getByTestId('planning-empty-state')).toHaveCount(0);
  await page.waitForTimeout(600);
  assert.equal(postCount(), postsBeforeReload, '刷新恢复已有建议不得再 POST 生成');
  assert.equal(fixtureCalls.length, callsBeforeReload, '刷新恢复不得调用模型');
  await page.getByRole('button', { name: '准备素材', exact: true }).click();
  await expect(page.getByTestId('formula-preparation-header')).toBeVisible();
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await expect(page.getByTestId('topic-planning-panel')).toBeVisible();
  await page.waitForTimeout(400);
  assert.equal(postCount(), postsBeforeReload, '切页回来不得自动生成');
  assert.equal(fixtureCalls.length, callsBeforeReload, '切页回来不得调用模型');

  // D) 显式重排（未锁定 AI 项）→ 锁定后冲突提示。
  const currentPanel = page.getByTestId('topic-planning-panel');
  const orderBefore = (await readPlan()).plans.map(plan => plan.id);
  await currentPanel.getByTestId(`plan-row-${p1.id}`).click();
  await currentPanel.getByTestId(`plan-move-down-${p1.id}`).click();
  await expect.poll(async () => (await readPlan()).plans.map(plan => plan.id), { timeout: 15_000 }).toEqual([p2.id, p1.id, p3.id, p4.id]);
  await expect(currentPanel.getByTestId('topic-planning-notice')).toContainText(/重排|顺序/);
  await expect(currentPanel.getByTestId(`plan-row-${p1.id}`)).toBeFocused();
  await currentPanel.getByTestId(`plan-move-up-${p1.id}`).click();
  await expect.poll(async () => (await readPlan()).plans.map(plan => plan.id), { timeout: 15_000 }).toEqual(orderBefore);
  await expect(currentPanel.getByTestId(`plan-row-${p1.id}`)).toBeFocused();

  // 右栏按条编辑 p1：只改这一条、默认锁定、保留主卖点/候选、其他选题不变、焦点回编辑入口。
  const beforeEditOthers = (await readPlan()).plans.filter(plan => plan.id !== p1.id).map(plan => ({ id: plan.id, question: plan.buyerQuestion, scene: plan.scene }));
  await currentPanel.getByTestId(`plan-row-${p1.id}`).click();
  await currentPanel.getByTestId('planning-edit-open').click();
  await expect(currentPanel.getByTestId('plan-edit-form')).toBeVisible();
  const editedScene = '周末午睡后，孩子把绘本摊在床头';
  const editedQuestion = '孩子午睡醒来，床头的绘本怎么收？';
  await currentPanel.getByTestId('plan-form-scene').fill(editedScene);
  await currentPanel.getByTestId('plan-form-pain').fill('床头散着绘本，想顺手收好');
  await currentPanel.getByTestId('plan-form-question').fill(editedQuestion);
  await currentPanel.getByTestId('plan-form-angle').fill('从午睡后收绘本的日常动作切入');
  await currentPanel.getByTestId('plan-edit-submit').click();
  await expect(currentPanel.getByTestId('plan-edit-form')).toHaveCount(0, { timeout: 15_000 });
  await expect(currentPanel.getByTestId('topic-planning-notice')).toContainText('已保存人工修改');
  await expect(currentPanel.getByTestId('planning-detail-question')).toHaveText(editedQuestion);
  await expect(currentPanel.getByTestId(`plan-row-${p1.id}`)).toContainText('已锁定');
  await expect(currentPanel.getByTestId(`plan-row-${p1.id}`)).toContainText('人工修改');
  await expect(currentPanel.getByTestId('planning-edit-open')).toBeFocused();
  view = await readPlan();
  const editedP1 = view.plans.find(plan => plan.id === p1.id);
  assert.equal(editedP1.source, 'manual');
  assert.equal(editedP1.locked, true);
  assert.equal(editedP1.editedByOperator, true);
  assert.equal(editedP1.scene, editedScene);
  assert.equal(editedP1.buyerQuestion, editedQuestion);
  assert.equal(editedP1.primaryPointId, fact.f1, '改策划保留主卖点');
  assert.equal(editedP1.candidates.length, 1, '改策划保留仍适用候选');
  assert.deepEqual(view.plans.filter(plan => plan.id !== p1.id).map(plan => ({ id: plan.id, question: plan.buyerQuestion, scene: plan.scene })), beforeEditOthers, '只改这一条，不串其他选题');
  // 锁定项参与显式重排 → 返回冲突提示且顺序不变（p1 仍第 1、p2 第 2）。
  const orderWithLocked = view.plans.map(plan => plan.id);
  await currentPanel.getByTestId(`plan-row-${p2.id}`).click();
  await currentPanel.getByTestId(`plan-move-up-${p2.id}`).click();
  await expect.poll(async () => (await currentPanel.getByTestId('topic-planning-notice').innerText()), { timeout: 10_000 }).toMatch(/重排冲突|保持原位/);
  await expect(currentPanel.getByTestId('topic-planning-notice')).toContainText('已锁定/人工修改的选题保持原位');
  assert.deepEqual((await readPlan()).plans.map(plan => plan.id), orderWithLocked, '锁定项不参与自动重排，顺序不变');

  // 409 冲突：外部窗口先改 p2 → 本页保存 409 显示冲突并重载，草稿保留；再次保存成功；只影响 p2。
  await currentPanel.getByTestId(`plan-row-${p2.id}`).click();
  await currentPanel.getByTestId('planning-edit-open').click();
  const draftScene = '草稿：客厅灯光下孩子准备听故事';
  const draftQuestion = '听完故事，绘本顺手放哪儿？';
  await currentPanel.getByTestId('plan-form-scene').fill(draftScene);
  await currentPanel.getByTestId('plan-form-question').fill(draftQuestion);
  // 未保存草稿跨步骤保留（切到第一步再回第二步，面板卸载重挂仍恢复编辑态）。
  await page.getByRole('button', { name: '准备素材', exact: true }).click();
  await expect(page.getByTestId('formula-preparation-header')).toBeVisible();
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await expect(page.getByTestId('plan-edit-form')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('plan-form-scene')).toHaveValue(draftScene);
  await expect(page.getByTestId('plan-form-question')).toHaveValue(draftQuestion);
  const staleRevision = (await readPlan()).revision;
  // 另一窗口用真实 PATCH 先修改 p2。
  await apiJson(`/api/live-mixcut/viral/topic-plan/plans/${encodeURIComponent(p2.id)}?projectId=${encodeURIComponent(p)}&batchId=${encodeURIComponent(b)}`, {
    expectedRevision: staleRevision, patch: { scene: '外部窗口先改的场景' },
  }, 'PATCH');
  const afterExternal = await readPlan();
  assert.equal(afterExternal.plans.find(plan => plan.id === p2.id).scene, '外部窗口先改的场景');
  await currentPanel.getByTestId('plan-edit-submit').click();
  await expect(currentPanel.getByTestId('plan-form-error')).toContainText(/保存冲突|已更新|刷新/, { timeout: 15_000 });
  await expect(currentPanel.getByTestId('topic-planning-conflict')).toBeVisible();
  await expect(currentPanel.getByTestId('plan-form-scene')).toHaveValue(draftScene, '冲突重载保留编辑草稿');
  await expect(currentPanel.getByTestId('plan-form-question')).toHaveValue(draftQuestion);
  assert.equal((await readPlan()).plans.find(plan => plan.id === p2.id).scene, '外部窗口先改的场景', '失败不假成功');
  await currentPanel.getByTestId('plan-edit-submit').click();
  await expect(currentPanel.getByTestId('plan-edit-form')).toHaveCount(0, { timeout: 15_000 });
  await expect(currentPanel.getByTestId('planning-detail-scene')).toHaveText(draftScene);
  await expect(currentPanel.getByTestId('planning-detail-question')).toHaveText(draftQuestion);
  view = await readPlan();
  assert.equal(view.plans.find(plan => plan.id === p2.id).scene, draftScene);
  assert.equal(view.plans.find(plan => plan.id === p2.id).locked, true);
  await expect(currentPanel.getByTestId(`plan-row-${p2.id}`)).toContainText('已锁定');
  await expect(currentPanel.getByTestId(`plan-row-${p1.id}`)).toContainText('#1');

  // 新增人工选题 → POST 真实读回 → 删除（确认）→ 恢复选中、其他不变。
  await currentPanel.getByTestId('planning-add-plan').click();
  await expect(currentPanel.getByTestId('plan-new-form')).toBeVisible();
  const countBeforeAdd = (await readPlan()).plans.length;
  await currentPanel.getByTestId('plan-form-scene').fill('睡前整理：把书收进床头');
  await currentPanel.getByTestId('plan-form-pain').fill('床头堆着几本书');
  await currentPanel.getByTestId('plan-form-question').fill('床头堆着几本书，怎么收才利落？');
  await currentPanel.getByTestId('plan-form-angle').fill('从睡前整理床头小物切入');
  await currentPanel.getByTestId('plan-form-solves').fill('床头置物板可以把绘本收在伸手可及的位置');
  await currentPanel.getByTestId('plan-form-benefit').fill('睡前少走一趟书桌，床边更利落');
  await currentPanel.getByTestId('plan-new-submit').click();
  await expect(currentPanel.getByTestId('plan-new-form')).toHaveCount(0, { timeout: 15_000 });
  await expect.poll(async () => (await readPlan()).plans.length, { timeout: 15_000 }).toBe(countBeforeAdd + 1);
  const addedView = await readPlan();
  const added = addedView.plans.at(-1);
  assert.equal(added.source, 'manual');
  assert.equal(added.locked, true);
  assert.equal(added.buyerQuestion, '床头堆着几本书，怎么收才利落？');
  await expect(currentPanel.getByTestId(`plan-row-${added.id}`)).toContainText('#5');
  await expect(currentPanel.getByTestId(`plan-row-${added.id}`)).toContainText('已锁定');
  await expect(currentPanel.getByTestId('planning-detail-question')).toHaveText('床头堆着几本书，怎么收才利落？');
  await currentPanel.getByTestId(`plan-delete-${added.id}`).click();
  await expect(currentPanel.getByTestId(`plan-delete-confirm-${added.id}`)).toBeVisible();
  await currentPanel.getByTestId(`plan-delete-confirm-${added.id}`).click();
  await expect.poll(async () => (await readPlan()).plans.length, { timeout: 15_000 }).toBe(countBeforeAdd);
  await expect(currentPanel.getByTestId(`plan-row-wrap-${added.id}`)).toHaveCount(0);
  await expect(currentPanel.getByTestId('topic-planning-notice')).toContainText('已删除 1 条选题');

  // E) 自定义人群 CRUD（纯文本；空白/重名错误来自真实接口）+ 自动/指定/空集合。
  const left2 = currentPanel.getByTestId('planning-column-settings');
  await left2.getByTestId('audience-create-submit').click();
  await expect(left2.getByTestId('audience-form-error')).toContainText('人群名称不能为空', { timeout: 10_000 });
  assert.equal((await readPlan()).audiences.all.length, 4, '空白名称不新增');
  await left2.getByTestId('audience-new-name').fill('亲子共读家庭');
  await left2.getByTestId('audience-create-submit').click();
  await expect(left2.getByTestId('audience-form-error')).toContainText('已有人群同名', { timeout: 10_000 });
  assert.equal((await readPlan()).audiences.all.length, 4, '重名不新增');
  await left2.getByTestId('audience-new-name').fill('夜间备课老师');
  await left2.getByTestId('audience-new-scene').fill('<b>备课</b>到深夜，书和资料摊在床边');
  await left2.getByTestId('audience-new-pain').fill('床边资料没处放');
  await left2.getByTestId('audience-new-question').fill('夜里备完课，资料怎么顺手收？');
  await left2.getByTestId('audience-new-angle').fill('从夜间备课收资料切入');
  await left2.getByTestId('audience-new-primary').selectOption(fact.f2);
  await left2.getByTestId('audience-create-submit').click();
  await expect(left2.getByTestId('audience-notice')).toContainText('夜间备课老师', { timeout: 10_000 });
  view = await readPlan();
  const custom = view.audiences.custom.find(item => item.name === '夜间备课老师');
  assert(custom, '新增自定义人群真实保存');
  assert.equal(custom.source, 'custom');
  assert.equal(custom.primaryPointId, fact.f2);
  assert.equal(custom.scene, '<b>备课</b>到深夜，书和资料摊在床边');
  const customRow = left2.getByTestId(`planning-audience-row-${custom.id}`);
  await expect(customRow).toContainText('自定义人群（运营输入）');
  await expect(customRow).toContainText('不是真实消费者调研');
  await expect(customRow).toContainText('<b>备课</b>到深夜');
  assert.equal(await customRow.locator('b').count(), 0, '自定义文本按纯文本渲染，不解析 HTML');
  await left2.getByTestId(`audience-edit-${custom.id}`).click();
  await expect(left2.getByTestId(`audience-edit-form-${custom.id}`)).toBeVisible();
  await left2.getByTestId('audience-edit-name').fill('夜间备课老师（改）');
  await left2.getByTestId('audience-edit-scene').fill('改后场景：夜里备课');
  await left2.getByTestId('audience-edit-save').click();
  await expect(left2.getByTestId('audience-notice')).toContainText('已修改自定义人群', { timeout: 10_000 });
  view = await readPlan();
  assert.equal(view.audiences.custom.find(item => item.id === custom.id).name, '夜间备课老师(改)', '名称按服务端 NFKC 归一化保存');
  assert.equal(view.audiences.custom.find(item => item.id === custom.id).scene, '改后场景：夜里备课');
  // 指定模式空集合：合法保存并阻塞，不偷偷回自动。
  await left2.getByTestId('planning-audience-assigned-radio').click();
  await expect(left2.getByTestId('planning-empty-assigned')).toContainText('不会偷偷改回自动', { timeout: 10_000 });
  view = await readPlan();
  assert.equal(view.settings.audienceMode, 'assigned');
  assert.deepEqual(view.settings.assignedAudienceIds, []);
  await expect(currentPanel.getByTestId('planning-suggest-blocked-reason')).toContainText('指定人群', { timeout: 10_000 });
  // 多选既有人群（AI + 自定义）真实 PATCH；再删除自定义人群自动从集合移除。
  await left2.getByTestId(`audience-select-${p1.audience.id}`).click();
  await expect.poll(async () => (await readPlan()).settings.assignedAudienceIds, { timeout: 10_000 }).toEqual([p1.audience.id]);
  await left2.getByTestId(`audience-select-${custom.id}`).click();
  await expect.poll(async () => (await readPlan()).settings.assignedAudienceIds, { timeout: 10_000 }).toEqual([p1.audience.id, custom.id]);
  await expect(left2.getByTestId('planning-empty-assigned')).toHaveCount(0);
  await left2.getByTestId(`audience-delete-${custom.id}`).click();
  await left2.getByTestId(`audience-delete-confirm-${custom.id}`).click();
  await expect(left2.getByTestId('audience-notice')).toContainText('同时已从指定人群集合移除', { timeout: 10_000 });
  view = await readPlan();
  assert.equal(view.audiences.custom.some(item => item.id === custom.id), false);
  assert.deepEqual(view.settings.assignedAudienceIds, [p1.audience.id]);
  await left2.getByTestId('planning-audience-auto').click();
  await expect.poll(async () => (await readPlan()).settings.audienceMode, { timeout: 10_000 }).toBe('auto');
  await expect(left2.getByTestId('audience-notice')).toContainText('自动分配');

  // F) 调整卖点 dialog（复用 07）：勾选保存 → 影响范围/待核对；不调模型；Escape 焦点归位。
  const callsBeforeAdjust = fixtureCalls.length;
  await currentPanel.getByTestId(`plan-row-${p1.id}`).click();
  const adjustBtn = left2.getByTestId('planning-adjust-sell-points');
  await adjustBtn.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByTestId('selling-point-library-dialog');
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  await expect(dialog.getByTestId('selling-point-library-close')).toBeFocused();
  // 主题默认收起 → 展开 th-bed 与 req-put，取消勾选 f1（主卖点事实）。
  const themeToggle = dialog.getByTestId('library-theme-toggle-th-bed');
  if (await themeToggle.getAttribute('aria-expanded') !== 'true') await themeToggle.click();
  const reqToggle = dialog.getByTestId('library-requirement-toggle-req-put');
  if (await reqToggle.getAttribute('aria-expanded') !== 'true') await reqToggle.click();
  await dialog.getByTestId(`library-fact-checkbox-${fact.f1}`).click();
  await expect(dialog.getByTestId('planning-adjust-impact')).toContainText('不重抽帧', { timeout: 15_000 });
  await expect(dialog.getByTestId('planning-adjust-impact')).toContainText('影响');
  await expect.poll(async () => {
    const points = await apiJson(`/api/live-mixcut/viral/selling-points?projectId=${encodeURIComponent(p)}&batchId=${encodeURIComponent(b)}&libraryId=${encodeURIComponent(seeded.libraryId)}`);
    return points.points.find(point => point.id === fact.f1).checked;
  }, { timeout: 10_000 }).toBe(false);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(adjustBtn).toBeFocused();
  await expect.poll(async () => {
    const next = await readPlan();
    return next.plans.find(plan => plan.id === p1.id).stale;
  }, { timeout: 15_000 }).toBe(true);
  await expect(currentPanel.getByTestId('planning-detail-stale')).toContainText(/已取消勾选|不再|待核对/);
  await expect(left2.getByTestId('planning-selected-points-meta')).toContainText('已勾选适用事实 2 项');
  await expect(currentPanel.getByTestId('planning-counts')).toContainText('已就绪 1 条');
  await expect(currentPanel.getByTestId(`plan-row-readiness-${p4.id}`)).toHaveText('可写（仅文字依据，无实拍演示）');
  assert.deepEqual((await readPlan()).plans.filter(plan => !plan.stale).map(plan => plan.id), [p4.id],
    '只撤销床头置物事实时，不依赖该事实的床沿选题仍可写');
  assert.equal(fixtureCalls.length, callsBeforeAdjust, '调整卖点不调模型/不重抽帧');
  // 重新勾选 f1 恢复。
  await adjustBtn.click();
  await expect(dialog).toBeVisible();
  const reqToggle2 = dialog.getByTestId('library-requirement-toggle-req-put');
  if (await reqToggle2.getAttribute('aria-expanded') !== 'true') await reqToggle2.click();
  await dialog.getByTestId(`library-fact-checkbox-${fact.f1}`).click();
  await expect.poll(async () => {
    const points = await apiJson(`/api/live-mixcut/viral/selling-points?projectId=${encodeURIComponent(p)}&batchId=${encodeURIComponent(b)}&libraryId=${encodeURIComponent(seeded.libraryId)}`);
    return points.points.find(point => point.id === fact.f1).checked;
  }, { timeout: 10_000 }).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => {
    const next = await readPlan();
    return next.plans.find(plan => plan.id === p1.id).stale;
  }, { timeout: 15_000 }).toBe(false);
  await expect(currentPanel.getByTestId('planning-counts')).toContainText('已就绪 4 条');

  // F2) 从右栏候选定位素材库并返回：恢复选中计划/右栏滚动/焦点；不改计划/不调模型。
  await currentPanel.getByTestId(`plan-row-${p1.id}`).click();
  const detailScroll = currentPanel.getByTestId('planning-right-scroll');
  const callsBeforeLocate = fixtureCalls.length;
  const locateButton = currentPanel.getByTestId('planning-candidate-locate-M01-0');
  await locateButton.scrollIntoViewIfNeeded();
  await locateButton.focus();
  const locateKey = await locateButton.getAttribute('data-focus-key');
  const savedRightScroll = await detailScroll.evaluate(element => element.scrollTop);
  assert(savedRightScroll > 0, '候选定位前右栏应已滚动到候选区');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('formula-preparation-header')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('library-locate-banner')).toContainText('M01');
  const materialCard = page.getByTestId(`material-card-${seeded.m01}`);
  await expect(materialCard).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
  await expect(materialCard).toBeFocused();
  await expect(page.getByTestId('material-preview-panel')).toContainText('M01');
  await expect(page.getByTestId('material-preview-panel').getByTestId('material-effective-range')).toContainText('0.6–2.5');
  await page.getByTestId('return-to-selling-points').click();
  await expect(page.getByTestId('topic-planning-panel')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('planning-detail')).toHaveAttribute('data-plan-id', p1.id);
  const restoredButton = page.getByTestId('planning-candidate-locate-M01-0');
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-focus-key') ?? ''), { timeout: 10_000 }).toBe(locateKey);
  await expect(restoredButton).toBeFocused();
  const restoredScroll = await page.getByTestId('planning-right-scroll').evaluate(element => element.scrollTop);
  assert(Math.abs(restoredScroll - savedRightScroll) <= 2, `返回应恢复右栏滚动 ${savedRightScroll}，实际 ${restoredScroll}`);
  await expect(page.getByTestId('planning-detail-question')).toHaveText(editedQuestion);
  assert.equal(fixtureCalls.length, callsBeforeLocate, '定位素材/返回不调用模型');

  // 调整卖点 dialog 内定位后返回重开并恢复原焦点（复用 07 受控 dialog 状态）。
  const adjustBtn3 = page.getByTestId('planning-adjust-sell-points');
  await adjustBtn3.focus();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  const themeToggle3 = dialog.getByTestId('library-theme-toggle-th-bed');
  if (await themeToggle3.getAttribute('aria-expanded') !== 'true') await themeToggle3.click();
  const reqToggle3 = dialog.getByTestId('library-requirement-toggle-req-put');
  if (await reqToggle3.getAttribute('aria-expanded') !== 'true') await reqToggle3.click();
  const dialogLocate = dialog.getByTestId('library-locate-req-put-M01');
  await expect(dialogLocate).toBeVisible();
  await dialogLocate.click();
  await expect(page.getByTestId('formula-preparation-header')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('material-card-' + seeded.m01)).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('return-to-selling-points').click();
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-focus-key') ?? ''), { timeout: 10_000 }).toBe(`locate:th-bed:req-put:${seeded.m01}`);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('planning-adjust-sell-points')).toBeFocused();

  // G) 显式替换未锁定 AI 选题：失败保留人工/旧稿并可重试；成功后只替换未锁定 AI，保留锁定人工项。
  const beforeReplace = await readPlan();
  const keptManual = beforeReplace.plans.filter(plan => plan.locked || plan.source === 'manual').map(plan => plan.id);
  assert(keptManual.includes(p1.id) && keptManual.includes(p2.id));
  const unlockedOld = beforeReplace.plans.filter(plan => !plan.locked && plan.source === 'ai').map(plan => plan.id);
  assert(unlockedOld.length >= 2, '仍有未锁定 AI 选题可显式替换');
  const replaceBox = currentPanel.getByTestId('planning-replace-unlocked');
  await replaceBox.check();
  state.mode = 'failOnce';
  const callsBeforeFail = fixtureCalls.length;
  const failPostBefore = postCount();
  // 首次计划条数已满足且未勾选替换时按钮禁用；勾选后允许显式重新生成。
  await expect(currentPanel.getByTestId('planning-suggest-action')).toHaveText('重新生成选题建议');
  await currentPanel.getByTestId('planning-suggest-action').click();
  await expect.poll(async () => (await readPlan()).suggestionRun?.state ?? '', { timeout: 20_000 }).toBe('failed');
  await expect(currentPanel.getByTestId('planning-suggestion-outcome')).toContainText(/生成失败|失败/, { timeout: 15_000 });
  await expect(currentPanel.getByTestId('planning-suggest-action')).toHaveText('重试生成选题建议');
  assert.equal(fixtureCalls.length, callsBeforeFail + 1);
  const afterFail = await readPlan();
  assert.deepEqual(afterFail.plans.map(plan => plan.id), beforeReplace.plans.map(plan => plan.id), '失败不丢已有计划与人工修改');
  assert.equal(afterFail.plans.length, beforeReplace.plans.length);
  // 重试（仍勾选替换）：假模型返回第二批不同选题；只替换未锁定 AI，人工锁定 p1/p2 保留。
  state.mode = 'retry';
  await currentPanel.getByTestId('planning-suggest-action').click();
  await expect.poll(async () => {
    const next = await readPlan();
    return next.suggestionRun?.state === 'completed' && next.plans.length >= beforeReplace.plans.length;
  }, { timeout: 30_000 }).toBe(true);
  await expect.poll(async () => {
    const next = await readPlan();
    return next.plans.some(plan => plan.buyerQuestion.includes('周末收拾卧室'));
  }, { timeout: 10_000 }).toBe(true);
  const afterReplace = await readPlan();
  assert.equal(postCount(), failPostBefore + 2, '失败与重试各显式 POST 一次');
  const manualAfter = afterReplace.plans.filter(plan => keptManual.includes(plan.id));
  assert.deepEqual(manualAfter.map(plan => plan.id), keptManual, '锁定/人工修改项保留');
  assert.equal(manualAfter.find(plan => plan.id === p1.id).buyerQuestion, editedQuestion);
  assert.equal(afterReplace.plans.filter(plan => unlockedOld.includes(plan.id)).length, 0, '旧未锁定 AI 项被显式替换');
  const replacedAi = afterReplace.plans.filter(plan => plan.source === 'ai' && !plan.locked && !plan.editedByOperator);
  assert.equal(replacedAi.length, 2, '补齐目标条数中未锁定 AI 数量：总目标 4 × 2 人工锁定 = 2 新 AI');
  assert(replacedAi.every(plan => !unlockedOld.includes(plan.id)));
  assert(replacedAi.every(plan => plan.buyerQuestion.includes('周末') || plan.buyerQuestion.includes('租') || plan.buyerQuestion.includes('翻') || plan.buyerQuestion.includes('夜读') || plan.buyerQuestion.includes('绘本')));
  await expect(currentPanel.getByTestId('planning-suggestion-outcome')).toContainText('已生成');
  await expect(currentPanel.getByTestId('planning-replace-unlocked')).not.toBeChecked();
  state.mode = 'success';
  await page.screenshot({ path: path.join(evidence, '03-after-explicit-replace.png') });

  // H) 两视口 1440×900 / 1280×720：三栏并排可达、无横向溢出/遮挡、核心操作可见、键盘列表可达。
  await expect(currentPanel.getByTestId(`plan-row-${p1.id}`)).toHaveAttribute('aria-pressed', 'true');
  for (const [width, height] of [[1440, 900], [1280, 720]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(250);
    const metrics = await currentPanel.evaluate(element => {
      const boxOf = node => {
        if (!node) return null;
        const rect = node.getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width,
          scrollWidth: node.scrollWidth, clientWidth: node.clientWidth };
      };
      const box = selector => boxOf(element.querySelector(selector));
      return {
        docScroll: document.documentElement.scrollWidth, win: window.innerWidth,
        panel: boxOf(element),
        left: box('[data-testid="planning-column-settings"]'),
        middle: box('[data-testid="planning-column-plans"]'),
        right: box('[data-testid="planning-right-scroll"]'),
      };
    });
    assert(metrics.panel && metrics.left && metrics.middle && metrics.right, '三栏都应渲染');
    assert(metrics.docScroll <= metrics.win + 1, `${width}×${height} 页面横向溢出 ${metrics.docScroll}>${metrics.win}`);
    assert(metrics.panel.scrollWidth <= metrics.panel.clientWidth + 1, `${width}×${height} 策划面板横向溢出`);
    for (const [name, column] of [['left', metrics.left], ['middle', metrics.middle], ['right', metrics.right]]) {
      assert(column.scrollWidth <= column.clientWidth + 1, `${width}×${height} ${name}栏横向溢出 ${column.scrollWidth}>${column.clientWidth}`);
      assert(column.width > 120, `${width}×${height} ${name}栏宽度应可用：${column.width}`);
    }
    assert(metrics.left.right <= metrics.middle.left + 1, '左栏与中栏不得重叠');
    assert(metrics.middle.right <= metrics.right.left + 1, '中栏与右栏不得重叠');
    assert(metrics.right.right <= metrics.win + 1, '右栏不得超出视口');
    // 核心操作逐个滚入视口核实可达（长栏允许内滚，不要求同屏全见）。
    for (const testId of [
      'planning-count-淘宝信息流', 'planning-template-淘宝信息流', 'planning-voice-mode', 'planning-save-settings',
      'planning-adjust-sell-points', 'planning-audience-auto', 'audience-new-name',
    ]) {
      const target = currentPanel.getByTestId(testId);
      await target.scrollIntoViewIfNeeded();
      await expect(target).toBeInViewport({ ratio: 0.99 });
    }
    for (const testId of ['planning-suggest-action', 'planning-write-script', 'planning-add-plan']) {
      const target = currentPanel.getByTestId(testId);
      await target.scrollIntoViewIfNeeded();
      await expect(target).toBeInViewport({ ratio: 0.99 });
    }
    for (const testId of ['planning-edit-open', 'planning-detail-question', 'planning-candidate-M01-0']) {
      const target = currentPanel.getByTestId(testId);
      await target.scrollIntoViewIfNeeded();
      await expect(target).toBeInViewport({ ratio: 0.99 });
    }
    await page.screenshot({ path: path.join(evidence, `04-three-columns-${width}x${height}.png`) });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  // 键盘：列表按钮聚焦后 ↑↓/Home/End 切换选中并保持焦点在行上。
  const rows = await readPlan();
  const firstRow = currentPanel.getByTestId(`plan-row-${rows.plans[0].id}`);
  const secondRow = currentPanel.getByTestId(`plan-row-${rows.plans[1].id}`);
  await firstRow.focus();
  await page.keyboard.press('ArrowDown');
  await expect(secondRow).toBeFocused();
  assert.equal(await secondRow.getAttribute('aria-pressed'), 'true');
  await expect(currentPanel.getByTestId('planning-detail')).toHaveAttribute('data-plan-id', rows.plans[1].id);
  await page.keyboard.press('Home');
  await expect(firstRow).toBeFocused();
  await page.keyboard.press('Enter');
  assert.equal(await firstRow.getAttribute('aria-pressed'), 'true');

  // 旧写稿/卖点库兼容入口仍在（新策划 UI 不阻断既有路径）。
  await expect(page.getByTestId('selling-point-library')).toBeVisible();
  await expect(page.getByRole('checkbox', { name: '写 淘宝信息流 的脚本', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '生成脚本', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /去准备素材|准备素材/ }).first()).toBeVisible();

  assert.deepEqual(pageErrors, [], '页面无未处理异常');
  assert.deepEqual(fixtureErrors, [], '假模型夹具无契约失败');
  const finalView = await readPlan();
  assert.equal(finalView.plans.filter(plan => plan.locked || plan.source === 'manual').length, keptManual.length);
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify({
    projectId: p, batchId: b, libraryId: seeded.libraryId,
    modelCalls: fixtureCalls, suggestionPosts: postCount(),
    finalRevision: finalView.revision,
    finalPlans: finalView.plans.map(plan => ({ id: plan.id, source: plan.source, locked: plan.locked, audience: plan.audience.name,
      question: plan.buyerQuestion, evidenceStatus: plan.evidenceStatus, candidates: plan.candidates.map(c => c.materialCode) })),
    finalAudiences: finalView.audiences.all.map(audience => ({ name: audience.name, source: audience.source })),
    finalSettings: finalView.settings, pageErrors, fixtureErrors,
    viewports: ['1440x900', '1280x720'],
    screenshots: fs.readdirSync(evidence).filter(name => name.endsWith('.png')).sort(),
    requests: requests.map(item => ({ method: item.method, path: item.path })),
  }, null, 2));
  console.log('PASS 09 topic planning UI: entry no-auto-call, settings PATCH readback, generate progress/cancel/continue, 3 personas + missing gap, detail/candidates/evidence chain no body, controlled write handoff gating, reload/tab restore, reorder/locked conflict, edit+409 draft recovery, add/delete, custom audience CRUD/plain text, auto/assigned/empty, adjust dialog impact/focus & locate return, explicit replace failure/retry, 1440/1280 no overflow, keyboard');
} catch (error) {
  if (page) {
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
    const body = await page.locator('body').innerText().catch(() => '');
    fs.writeFileSync(path.join(evidence, 'failure.txt'), `${error instanceof Error ? error.stack ?? error.message : String(error)}\n\nBODY:\n${body}\n\nCALLS=${JSON.stringify(fixtureCalls)}\nFIXTURE_ERRORS=${JSON.stringify(fixtureErrors)}\nLOGS:\n${logs}`);
  }
  throw error;
} finally {
  if (browser) await browser.close().catch(() => {});
  await stopTestServer(server, origin).catch(() => {});
  fixture.closeAllConnections();
  await new Promise(resolve => fixture.close(resolve));
  fs.writeFileSync(path.join(evidence, 'server.log'), logs);
  fs.rmSync(root, { recursive: true, force: true });
}
