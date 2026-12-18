import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';
import {
  createProviderOutputError,
  ProviderDiagnosticError,
} from '../lib/script-providers/error-diagnostics.ts';
import { VIRAL_COPY_PROMPT_VERSION } from '../lib/live-mixcut/viral/copywriter.ts';

/**
 * 07 写脚本：运行控制（真 SQLite、假文本模型）。
 *
 * 覆盖：前置检查、冻结、正常写完、份数、停止和继续、单条重试、调用上限、
 * 文风缓存命中、并发 2、上次运行没正常结束的收尾。
 * 不调用任何真实收费模型；素材画面分析和原声识别用缓存直接写。
 */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'viral-copy-run-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY = 'fake-asr-key';
process.env.CREATIVE_STUDIO_VOLC_ASR_URL = 'https://asr-fixture.invalid/transcribe';
delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;
delete process.env.FINAL_EDIT_ALIGNMENT_MODEL;
const db = new Database(path.join(root, 'workbench.db'));

const VO_LINE = '养猫三年，我终于敢买真皮沙发了。';
const REF_TEXT = '开头先问：你家客厅是不是也不大？\n中间说：挑沙发那阵子，我跑了很多家店。\n结尾给理由：喜欢就早点下手。';
const TEMPLATE_ROWS = [
  ['脚本编号', '类目', '子类目', '模板名称', '标题', '参考文案', '结构拆解', '结构摘要', '模板ID'],
  ['J1', '沙发', '真皮沙发', '云朵真皮沙发', '客厅不大也能放的真皮沙发', REF_TEXT, '钩子>痛点>卖点>逼单', '先问一句再说顾虑', 'tpl-1'],
  ['J2', '沙发', '功能沙发', '占位模板', '占位', '测试文本', '', '', 'tpl-2'],
  ['J3', '沙发', '功能沙发', '云朵功能沙发', '能躺能坐的功能沙发', REF_TEXT, '钩子>痛点>卖点>逼单', '先问一句再说顾虑', 'tpl-3'],
];

/**
 * 新计划请求的假回答补齐约定字段（买家问题/结尾/每段 evidenceRefs、actionRefs）；
 * 没启用计划的旧请求保持旧形状不动，兼容路径照旧跑。
 */
function withPlanReply(reply: unknown, payload: Record<string, unknown>): unknown {
  if (payload.planVersion !== 'copy-plan/1' || !reply || typeof reply !== 'object') return reply;
  const body = reply as { segments?: Array<Record<string, unknown>>; buyerQuestion?: unknown; ending?: unknown };
  if (!Array.isArray(body.segments) || !body.segments.length) return reply;
  const question = payload.buyerQuestion as { id?: string; text?: string } | undefined;
  const evidenceCount = Array.isArray(payload.evidenceRefs) ? payload.evidenceRefs.length : 0;
  const allEvidenceRefs = Array.from({ length: evidenceCount }, (_, index) => index + 1);
  const lastText = String(body.segments.at(-1)?.text ?? '');
  return {
    ...body,
    buyerQuestion: body.buyerQuestion ?? { id: question?.id ?? '', text: question?.text ?? '' },
    ending: body.ending ?? { type: 'cta', text: lastText },
    segments: body.segments.map(segment => ({
      ...segment,
      evidenceRefs: segment.evidenceRefs ?? allEvidenceRefs,
      actionRefs: segment.actionRefs ?? [],
    })),
  };
}

/** 和 copywriter 测试同款：按提示词里的 kind 回答的假模型，并记录并发峰值。 */
function makeRunModel(handlers: {
  draft?: (attempt: number, callIndex: number) => unknown;
  repair?: (payload: Record<string, unknown>, attempt: number) => unknown;
  delayMs?: number;
  onDraft?: (attempt: number) => void;
  /** 按提示词里的口播预分配改写首稿（模拟模型照提示词写），默认关闭。 */
  adaptVoice?: boolean;
}) {
  const calls: string[] = [];
  const counters = { draft: 0, template_analysis: 0, point_filter: 0, repair: 0 };
  let inFlight = 0;
  let maxInFlight = 0;
  const model = {
    id: 'fake-run-text', name: '假运行模型', model: 'fake-run/1',
    async complete(input: { systemPrompt: string; userPrompt: string }) {
      const payload = JSON.parse(input.userPrompt) as Record<string, unknown>;
      const rawKind = String(payload.kind ?? payload.task ?? '');
      if (rawKind === 'compare_selling_points_with_materials') {
        // 06 的卖点↔镜头对照：只给第 1 条卖点找到镜头。
        return { matches: [{ pointId: 'SP1', materialCodes: ['G1'] }] };
      }
      const kind = rawKind.replace(/^viral_/, '');
      calls.push(kind);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        if (handlers.delayMs) await new Promise(resolve => setTimeout(resolve, handlers.delayMs));
        if (kind === 'point_filter') { counters.point_filter += 1; return { keep: [1, 2] }; }
        if (kind === 'template_analysis') {
          counters.template_analysis += 1;
          return { 说话感觉: '像朋友聊天', 开头词: ['你家'], 句长: '短句', 钩子套路: '先问一句', 结尾方式: '给理由',
            禁用词: ['绝了'], 结构走向: ['侧面开场', '坐下验证', '结尾行动'] };
        }
        if (kind === 'draft') {
          counters.draft += 1;
          handlers.onDraft?.(counters.draft);
          let reply: unknown;
          if ((payload.template as { requiredSegmentLabels?: string[] }).requiredSegmentLabels) {
            reply = {
              title: '沙发靠背从侧面看', coverTitleParts: { primary: '靠背有多高', secondary: '坐给你看' }, note: '保持由外形到实坐。',
              segments: [
                { label: '侧面开场', text: '先绕到沙发侧边，这样一眼就能看清靠背的高度。', refs: [] },
                { label: '坐下验证', text: '靠背高 97 厘米，坐下以后肩背能靠住，抬头时也能顺势靠一靠。', refs: [1] },
                { label: '结尾行动', text: '在详情里看看靠背尺寸。', refs: [] },
              ],
            };
          } else {
            reply = handlers.draft?.(counters.draft, counters.draft) ?? draftVariant(counters.draft);
          }
          return withPlanReply(handlers.adaptVoice ? withVoiceAssignment(reply, payload) : reply, payload);
        }
        if (kind === 'repair') {
          counters.repair += 1;
          const fallback = (payload.currentDraft as { segments?: unknown })?.segments
            ? payload.currentDraft : draftVariant(1);
          return withPlanReply(handlers.repair?.(payload, counters.repair) ?? fallback, payload);
        }
        throw new Error(`测试没有为 ${kind} 准备回答`);
      } finally {
        inFlight -= 1;
      }
    },
  };
  return { model, calls, counters, stats: () => ({ maxInFlight }) };
}

let pureHookSerial = 0;
/** 测试夹具的中文序号，避开正文阿拉伯数字（新计划会把数字当参数核对原文出处）。 */
function chineseNumber(value: number): string {
  return String(value).split('').map(digit => '零一二三四五六七八九'[Number(digit)]).join('');
}

/**
 * 按提示词里的口播分配改写首稿：分到哪句就逐字写哪句，纯配音就换成不含口播的句子。
 * 口播预分配现在写进计划项，夹具也要跟着照做，否则会被漏口播/偷用口播门禁拦下。
 */
function withVoiceAssignment(value: unknown, payload: Record<string, unknown>): unknown {
  if (!value || typeof value !== 'object') return value;
  const draft = value as { segments?: unknown };
  if (!Array.isArray(draft.segments) || !draft.segments.length) return value;
  const assignment = payload.voiceOverAssignment as { line?: string } | undefined;
  const hardRules = (payload.hardRules as string[] | undefined) ?? [];
  const pure = !assignment && hardRules.some(rule => rule.includes('没有分到口播镜头'));
  if (!assignment && !pure) return value;
  pureHookSerial += 1;
  // 纯配音的开头句也要每条不同，否则整批判重会把不同脚本判成同一句（夹具手段）。
  // 新计划下正文里的阿拉伯数字会被当成参数核对原文，这里用中文序号标记，不写无来源数字。
  const hook = assignment?.line ?? `先看这张沙发的皮面纹理第${chineseNumber(pureHookSerial)}号样品的细节很清楚。`;
  return {
    ...draft,
    segments: draft.segments.map((segment, index) => index === 0 && segment && typeof segment === 'object'
      ? { ...(segment as Record<string, unknown>), text: hook } : segment),
  };
}

/** 每条文案一套写法：钩子逐字写口播台词，痛点/卖点/逼单都换，避免整批判重命中。 */
function draftVariant(index: number) {
  const variants = [
    // 新计划下每条假稿都要真的回答本题主卖点（sp1 半青皮或 sp2 高靠背）并引原文事实，数字只用原文出现过的。
    { title: '真皮沙发放心养猫', coverPrimary: '养猫也能买真皮', pain: '怕猫抓，也怕日常打理麻烦，很多人卡在这一步。', selling: '这张沙发用半青皮，皮面厚 1.2 毫米，猫爪划一下也不心疼，靠背高 97 厘米。', cta: '点下方链接看看。' },
    { title: '养猫家庭选沙发', coverPrimary: '关键看皮面', pain: '担心猫抓，也担心难清理，这些顾虑我都懂。', selling: '选用半青皮这个材质，皮面厚 1.2 毫米，钥匙划一下也不留印子，靠背足足高 97 厘米。', cta: '喜欢就点下方链接。' },
    { title: '客厅里养猫也能用', coverPrimary: '打理不麻烦', pain: '家里有猫，选沙发怕抓花，我也纠结很久。', selling: '这张沙发的皮面采用半青皮，皮面厚 1.2 毫米，摸着扎实，高靠背有 97 厘米。', cta: '想看细节点下方链接。' },
    { title: '先摸摸扶手再挑沙发', coverPrimary: '扶手摸起来怎样', pain: '我挑沙发总要坐一会儿，胳膊搭在扶手上才知道合不合适。', selling: '手掌从采用半青皮的皮面上慢慢滑过去，皮面厚 1.2 毫米，纹理能摸得到，坐下去靠背有 97 厘米高。', cta: '想看纹理就点下方链接。' },
  ];
  const variant = variants[(index - 1) % variants.length];
  return {
    title: variant.title,
    coverTitleParts: { primary: variant.coverPrimary, secondary: '沙发怎么挑' },
    note: '',
    segments: [
      { label: '钩子', text: VO_LINE, refs: [] },
      { label: '痛点', text: variant.pain, refs: [1] },
      { label: '卖点', text: variant.selling, refs: [2] },
      { label: '逼单', text: variant.cta, refs: [] },
    ],
  };
}

/** 首稿两次都不合法：模拟这条文案失败。 */
const badDraft = () => ({ segments: [] });

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','写文案');");
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding, getFormulaMaterialIndex, setFormulaMaterialDisabled } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { createLiveMixcutBatch } = await import('../lib/live-mixcut/batches.ts');
  const { formulaMaterialAnalysisGap } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { organizeFormulaMaterialNotes, readFormulaMaterialNotes } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const { saveFormulaSourceSpeechCache } = await import('../lib/live-mixcut/formula/speech-cache.ts');
  const { captureFormulaSpeechService } = await import('../lib/live-mixcut/formula/speech-provider.ts');
  const { VIDEO_ACTION_ANALYSIS_METHOD: method } = await import('../lib/media-core/adapters/video-analysis.ts');
  const { importViralTemplateLibrary } = await import('../lib/live-mixcut/viral/templates.ts');
  const {
    startViralWriteRun, cancelViralWriteRun, continueViralWriteRun, retryViralCopy,
    deleteViralDraft, editViralDraft, clearViralDrafts, readViralDraftReview,
    readViralWriteProgress, readViralWriteOverview, estimateViralWriteSettings,
    currentViralWriteConcurrency,
  } = await import('../lib/live-mixcut/viral/copy-run.ts');
  const { compareSellingPointsWithMaterials } = await import('../lib/live-mixcut/viral/comparisons.ts');
  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);

  const batch = createBatchProduction(db, 'p', '写文案', undefined, { planningMode: 'formula' });
  let colorSeed = 0x402020;
  async function shotAsset() {
    const file = path.join(root, `shot-${colorSeed}.mp4`);
    colorSeed = (colorSeed + 0x1d47) & 0xffffff;
    await runFfmpeg(['-f', 'lavfi', '-i', `color=0x${colorSeed.toString(16).padStart(6, '0')}:s=64x64:r=24:d=1`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
    return registerManagedCopy(db, 'p', { sourcePath: file });
  }
  const g1Asset = await shotAsset();
  const vo1Asset = await shotAsset();
  const vo2Asset = await shotAsset();
  const vo3Asset = await shotAsset();
  const g1 = registerFormulaAssetBinding(db, 'p', batch, { assetId: g1Asset,
    sourcePath: '素材/G1_钩子镜头_悬念-抗造_淘宝信息流_单人出镜_猫爪划皮面.mp4' });
  const vo1 = registerFormulaAssetBinding(db, 'p', batch, { assetId: vo1Asset,
    sourcePath: `素材/VO1_通用口播话术_口播-真人_全平台_单人出镜_“${VO_LINE}”.mp4` });
  const VO2_LINE = '预算想买真皮沙发的，机会来了。';
  const vo2 = registerFormulaAssetBinding(db, 'p', batch, { assetId: vo2Asset,
    sourcePath: `素材/VO2_通用口播话术_口播-真人_小红书_单人出镜_“${VO2_LINE}”.mp4` });
  const vo3 = registerFormulaAssetBinding(db, 'p', batch, { assetId: vo3Asset,
    sourcePath: '素材/VO3_通用口播话术_口播-真人_全平台_单人出镜.mp4' });

  // 画面分析：本地写结果，不调模型；口播写原声识别缓存。每个编号都是不同内容，
  // 不能拿同一段红色画面冒充多个镜头，否则身份去重会把它们合成一条。
  const notes = readFormulaMaterialNotes(db, 'p', batch);
  const vision = { id: 'fake-vision', name: '假画面', model: 'fake/1', analyze: async () => ({
    method, durationUs: 3_000_000, summary: '猫爪划过皮面', sellingPoints: [],
    semanticTags: [], qualityIssues: [], coverFrameTimesUs: [],
    usableRanges: [{ startUs: 600_000, endUs: 2_500_000, qualityScore: 0.9 }],
    scenes: [{ startUs: 0, endUs: 3_000_000, description: '猫爪划过皮面', labels: [], qualityScore: 0.9 }],
    folders: [],
  }) };
  const speechService = captureFormulaSpeechService();
  assert.equal(speechService.configured, true);
  saveFormulaSourceSpeechCache(db, 'p', { contentFingerprint: vo1.contentFingerprint,
    serviceIdentityJson: JSON.stringify(speechService.identity),
    result: { algorithmVersion: 'formula-source-speech/1', executionReady: false, assetId: vo1Asset,
      contentFingerprint: vo1.contentFingerprint, status: 'transcribed', sourceId: 'fixture-source',
      mediaDurationUs: 5_000_000, reviewStatus: 'pending', text: `三二一开始。${VO_LINE}OK.`,
      words: [
        { text: '三二一开始', startUs: 0, endUs: 1_200_000 },
        { text: '养猫三年', startUs: 1_200_000, endUs: 2_000_000 },
        { text: '我终于敢买真皮沙发了', startUs: 2_000_000, endUs: 3_800_000 },
        { text: 'OK', startUs: 4_200_000, endUs: 4_400_000 },
      ], audioStreamIndex: 0, transcriptionIdentity: null } });
  saveFormulaSourceSpeechCache(db, 'p', { contentFingerprint: vo2.contentFingerprint,
    serviceIdentityJson: JSON.stringify(speechService.identity),
    result: { algorithmVersion: 'formula-source-speech/1', executionReady: false, assetId: vo2Asset,
      contentFingerprint: vo2.contentFingerprint, status: 'transcribed', sourceId: 'fixture-vo2',
      mediaDurationUs: 5_000_000, reviewStatus: 'pending', text: `三二一开始。${VO2_LINE}OK.`,
      words: [{ text: '三二一开始', startUs: 0, endUs: 1_200_000 }, { text: '预算想买真皮沙发的', startUs: 1_200_000, endUs: 3_000_000 },
        { text: '机会来了', startUs: 3_000_000, endUs: 3_800_000 }],
      audioStreamIndex: 0, transcriptionIdentity: null } });
  saveFormulaSourceSpeechCache(db, 'p', { contentFingerprint: vo3.contentFingerprint,
    serviceIdentityJson: JSON.stringify(speechService.identity),
    result: { algorithmVersion: 'formula-source-speech/1', executionReady: false, assetId: vo3Asset,
      contentFingerprint: vo3.contentFingerprint, status: 'transcribed', sourceId: 'fixture-vo3',
      mediaDurationUs: 5_000_000, reviewStatus: 'pending', text: '三二一开始。随便说一句。OK.',
      words: [{ text: '三二一开始', startUs: 0, endUs: 1_200_000 }, { text: '随便说一句', startUs: 1_200_000, endUs: 3_000_000 },
        { text: 'OK', startUs: 4_200_000, endUs: 4_400_000 }],
      audioStreamIndex: 0, transcriptionIdentity: null } });
  await organizeFormulaMaterialNotes(db, 'p', batch,
    { expectedRevision: notes.revision, bindingIds: [g1.id, vo1.id, vo2.id, vo3.id] }, vision);

  // 卖点库：2 条勾选的卖点（v12 的 factText 列）。
  const now = new Date().toISOString();
  const libraryId = 'lib-1';
  db.prepare(`INSERT INTO live_mixcut_viral_selling_point_libraries
    (id,projectId,revision,sourceFingerprint,modelJson,status,reportJson,createdAt)
    VALUES (?,'p',1,'fp','{}','ready',?,?)`).run(libraryId,
    JSON.stringify({ pages: [{ pageIndex: 0, filename: 'detail.png', width: 1200, height: 4000, tileCount: 1, productName: '云朵沙发', category: '沙发', subCategory: '真皮沙发', brand: '' }] }), now);
  const insertPoint = db.prepare(`INSERT INTO live_mixcut_viral_selling_points
    (id,libraryId,ordinal,title,factText,detail,evidence,limitsJson,checked,createdAt)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  insertPoint.run('sp1', libraryId, 0, '半青皮', '采用半青皮，皮面厚 1.2 毫米', '半青皮耐刮', '详情页原文一', '["仅中荔枝纹款"]', 1, now);
  insertPoint.run('sp2', libraryId, 1, '高靠背', '靠背高 97 厘米', '靠背 97 厘米', '详情页原文二', '[]', 1, now);

  // 模板库：一条可用 + 一条不可用。
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('沙发');
  for (const row of TEMPLATE_ROWS) sheet.addRow(row);
  const bytes = Buffer.from(await book.xlsx.writeBuffer());
  const imported = await importViralTemplateLibrary(db, { bytes, filename: '模板.xlsx' });
  assert.equal(imported.counts.usable, 2);

  // 1. 总览：前置条件齐、预估、冻结前的显示数据。
  let overview = readViralWriteOverview(db, 'p', batch);
  assert.equal(overview.readiness.ok, true, overview.readiness.messages.join('；'));
  assert.equal(overview.readiness.checkedPoints, 2);
  assert.equal(overview.readiness.usableTemplates, 2);
  assert(overview.readiness.voiceLineCount >= 1);
  assert.deepEqual(overview.material.voiceLines, [VO_LINE, '随便说一句', '预算想买真皮沙发的，机会来了。'],
    '有计划台词用计划台词；没有计划台词的旧 VO 用清洗后的实际原声');
  // P3：报告里写了子类目「真皮沙发」，自动挑模板要先挑真皮沙发。
  const { inferViralSubCategory } = await import('../lib/live-mixcut/viral/template-match.ts');
  assert.equal(inferViralSubCategory({ category: '沙发', productName: '云朵沙发', sellingPointTexts: ['半青皮'],
    templateSubCategories: ['功能沙发', '真皮沙发'] }), null, '只有类目词「沙发」匹配不到子类目');
  assert.equal(inferViralSubCategory({ category: '沙发', productName: '云朵沙发', sellingPointTexts: ['采用真皮半青皮'],
    templateSubCategories: ['功能沙发', '真皮沙发'] }), '真皮沙发', '卖点里的「真皮」能匹配到真皮沙发');
  assert.equal(inferViralSubCategory({ category: '沙发', reportedSubCategory: '真皮沙发',
    templateSubCategories: ['功能沙发', '真皮沙发'] }), '真皮沙发', '报告里有子类目时直接用');
  assert.equal(overview.material.groups.some(group => group.group === '悬念-抗造'), true);
  assert.equal(overview.run, null);
  assert.deepEqual(overview.sellingPoints.points.map(point => [point.id, point.checked]), [['sp1', true], ['sp2', true]]);

  const estimate = estimateViralWriteSettings({ platformCounts: { 淘宝信息流: 2 }, copies: 2 });
  assert.deepEqual(estimate, {
    scriptCount: 2, outputCount: 4, estimatedCalls: 2, draftCalls: 2, preparationCalls: 0,
    maximumRepairCalls: 2, maximumCalls: 4, estimatedSeconds: 10, concurrency: 4, overLimit: false,
  }, '缓存全命中时每条 1 次首稿，默认 4 路并发，每条最多再加 1 次修补');

  // 2. 开始前检查：缺画面分析 / 缺原声 / 没勾卖点 / 没模板，都要写清缺什么。
  db.prepare('DELETE FROM live_mixcut_formula_material_analysis WHERE contentFingerprint=?').run(g1.contentFingerprint);
  overview = readViralWriteOverview(db, 'p', batch);
  assert.equal(overview.readiness.ok, false);
  assert.match(overview.readiness.messages.join('；'), /画面分析/);
  assert.match(overview.readiness.messages.join('；'), /G1.*G1_/, '缺口提示必须直接定位素材编号和文件名');
  await assert.rejects(startViralWriteRun(db, 'p', batch, { platformCounts: { 淘宝信息流: 1 }, providerId: 'fake-run-text' },
    makeRunModel({}).model), /画面分析/);

  await organizeFormulaMaterialNotes(db, 'p', batch,
    { expectedRevision: readFormulaMaterialNotes(db, 'p', batch).revision, bindingIds: [g1.id] }, vision);
  // 引用和缓存分开存：只撤掉当前引用，不改真实内容；再分析时复用仍在的原声缓存。
  db.prepare(`DELETE FROM live_mixcut_formula_material_speech_references
    WHERE collectionId=(SELECT id FROM live_mixcut_formula_collections WHERE projectId=? AND batchId=?)`).run('p', batch);
  overview = readViralWriteOverview(db, 'p', batch);
  assert.match(overview.readiness.messages.join('；'), /原声识别/);
  await organizeFormulaMaterialNotes(db, 'p', batch,
    { expectedRevision: readFormulaMaterialNotes(db, 'p', batch).revision, bindingIds: [vo1.id, vo2.id, vo3.id] }, vision);

  db.prepare('UPDATE live_mixcut_viral_selling_points SET checked=0').run();
  overview = readViralWriteOverview(db, 'p', batch);
  assert.match(overview.readiness.messages.join('；'), /卖点/);
  db.prepare('UPDATE live_mixcut_viral_selling_points SET checked=1').run();
  db.prepare('UPDATE live_mixcut_viral_template_entries SET disabled=1').run();
  overview = readViralWriteOverview(db, 'p', batch);
  assert.match(overview.readiness.messages.join('；'), /模板/);
  db.prepare('UPDATE live_mixcut_viral_template_entries SET disabled=0').run();
  assert.equal(readViralWriteOverview(db, 'p', batch).readiness.ok, true);

  const failedAsset = await shotAsset();
  const failed = registerFormulaAssetBinding(db, 'p', batch, { assetId: failedAsset, sourcePath: '素材/G13_未分析.mp4' });
  const alias = registerFormulaAssetBinding(db, 'p', batch, { assetId: failedAsset, sourcePath: '备份/G14_未分析.mp4' });
  const missing = readViralWriteOverview(db, 'p', batch).readiness;
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.materialGaps.map(item => item.assetId), [failedAsset]);
  assert.equal(formulaMaterialAnalysisGap(db, 'p', batch, ['G13', 'G14']).missingSources, 2);

  setFormulaMaterialDisabled(db, 'p', batch, failedAsset, true);
  const disabledIndex = getFormulaMaterialIndex(db, 'p', batch);
  assert.equal(disabledIndex.bindings.filter(item => item.assetId === failedAsset && item.excludedReason === 'disabled').length, 2);
  assert(disabledIndex.codes.every(item => !item.candidateAssetIds.includes(failedAsset)));
  assert.equal(formulaMaterialAnalysisGap(db, 'p', batch, ['G13', 'G14']).missingSources, 0);
  setFormulaMaterialDisabled(db, 'p', batch, failedAsset, true);
  assert.equal(getFormulaMaterialIndex(db, 'p', batch).revision, disabledIndex.revision, '重复停用幂等');
  const selection = readFormulaMaterialNotes(db, 'p', batch).defaultSelection;
  assert(!selection.includes(failed.id) && !selection.includes(alias.id));
  assert.equal(readViralWriteOverview(db, 'p', batch).readiness.ok, true);

  const copy = createLiveMixcutBatch(db, 'p', { name: '复制输入', sourceBatchId: batch, copyInputs: true });
  assert.equal(readViralWriteOverview(db, 'p', copy.id).readiness.missingAnalysis, 0);
  setFormulaMaterialDisabled(db, 'p', copy.id, failedAsset, false);
  assert.equal(readViralWriteOverview(db, 'p', copy.id).readiness.missingAnalysis, 1);
  assert.equal(readViralWriteOverview(db, 'p', batch).readiness.ok, true, '恢复其它批次时，当前批次继续停用');

  // 3. 先跑一次 06 的卖点↔镜头对照：写文案时主卖点只挑有镜头的卖点。
  const comparisonModel = makeRunModel({}).model;
  await compareSellingPointsWithMaterials(db, 'p', batch, { libraryId, model: comparisonModel });

  // 4. 正常写：冻结、并发 2、同一模板第二次写命中文风缓存、整批不重复。
  const firstModel = makeRunModel({ delayMs: 5 });
  const capturedDrafts: Array<Record<string, unknown>> = [];
  const firstRunModel = {
    ...firstModel.model,
    async complete(input: { systemPrompt: string; userPrompt: string }) {
      const payload = JSON.parse(input.userPrompt) as Record<string, unknown>;
      if (payload.kind === 'viral_draft') capturedDrafts.push(payload);
      return firstModel.model.complete(input);
    },
  };
  const firstRun = await startViralWriteRun(db, 'p', batch,
    { planVersion: 'copy-plan/1', platformCounts: { 淘宝信息流: 1 }, durations: { 淘宝信息流: 15 }, copies: 1, providerId: 'fake-run-text' },
    firstRunModel);
  assert.equal(firstRun.run?.state, 'completed');
  const frozenRow = db.prepare('SELECT frozenJson FROM live_mixcut_viral_write_runs WHERE id=?')
    .get(firstRun.run?.id) as { frozenJson: string };
  const frozenItems = JSON.parse(frozenRow.frozenJson).materialSnapshot.items as Array<{ assetId: string }>;
  assert(frozenItems.some(item => item.assetId === g1Asset) && !frozenItems.some(item => item.assetId === failedAsset));
  assert.deepEqual(firstRun.run?.counts, { total: 1, ready: 1, failed: 0, queued: 0, writing: 0 });
  assert.equal(firstRun.scripts.length, 1, '份数 1 时一条文案一行');
  assert.equal(firstRun.scripts[0].status, 'ready');
  assert(firstRun.scripts[0].bodyText.includes(VO_LINE), '口播台词逐字保留');
  assert.equal(firstRun.scripts[0].lines.at(-1)?.paragraph, 'cta');
  assert(firstRun.scripts[0].callCount > 0);
  assert.equal(firstModel.counters.template_analysis, 1, '第一次写要拆解模板结构');
  assert.equal(firstModel.counters.point_filter, 1, '第一次写要筛选卖点');
  const draftPayload = capturedDrafts[0] as { sellingPoints?: Array<{ title: string; hasFootage: boolean | null }>; rules?: string[] };
  assert.deepEqual(draftPayload.sellingPoints?.map(point => [point.title, point.hasFootage]),
    [['半青皮', true], ['高靠背', false]], '06 有结果时，卖点带上有没有镜头');
  assert(draftPayload.rules?.some(rule => rule.includes('无镜头')), '提示词写进「没镜头的卖点最多带一句」');
  assert.equal(firstRun.run?.frozen?.pointCount, 2, '卖点勾选冻结进运行');
  assert.equal(firstRun.run?.frozen?.promptVersion, VIRAL_COPY_PROMPT_VERSION,
    '写稿行为变了要升提示词版本，旧缓存随之失效');
  assert.equal(firstRun.scripts[0]!.template.name, '云朵真皮沙发', '同子类目优先：先挑真皮沙发模板');
  // 05：写稿计划冻结/回读——问题、主卖点、结构化原文、候选动作与结尾都随运行落库。
  const firstFrozen = JSON.parse(frozenRow.frozenJson);
  assert.equal(firstFrozen.structureVersion, 'viral-write-frozen/3');
  assert.equal(firstFrozen.planVersion, 'copy-plan/1');
  const firstPlan = firstRun.run!.plan[0]!;
  assert.equal(firstPlan.planVersion, 'copy-plan/1');
  assert.equal(firstPlan.primaryPointId, firstPlan.buyerQuestion!.pointId);
  assert.match(firstPlan.buyerQuestion?.text ?? '', /到底怎么样/);
  assert.equal(firstPlan.evidenceRefs?.[0]?.evidenceQuote, '详情页原文一');
  assert(firstPlan.evidenceRefs?.[0]?.limits.some(limit => limit.kind === 'model' && limit.text.includes('荔枝纹')),
    '卖点限定保留 kind/text，不再压平成字符串');
  assert.deepEqual(firstPlan.candidateActions, [], '素材分析没有 02 动作证据时不伪造候选动作');
  assert.equal(firstPlan.coverage?.complete, false);
  assert(firstPlan.coverage?.reasons.some(reason => reason.includes('候选动作为空')));
  assert.equal(firstRun.run?.frozen?.structureVersion, 'viral-write-frozen/3');
  assert.equal(firstRun.run?.frozen?.materialSnapshotVersion, 'viral-material-snapshot/2');
  const firstNotes = JSON.parse((db.prepare('SELECT notesJson FROM live_mixcut_viral_scripts WHERE id=?')
    .get(firstRun.scripts[0]!.id) as { notesJson: string }).notesJson);
  assert.equal(firstNotes.planVersion, 'copy-plan/1');
  assert.equal(firstNotes.buyerQuestion.id, firstPlan.buyerQuestion!.id);
  assert.equal(firstNotes.primaryPointId, firstPlan.primaryPointId);
  assert.equal(firstNotes.questionId, firstPlan.buyerQuestion!.id);
  assert.equal(firstNotes.evidenceRefs.length, 2);
  assert.equal(firstNotes.ending.questionId, firstPlan.buyerQuestion!.id);
  assert(Array.isArray(firstNotes.planChecks));
  const firstDraftPayload = capturedDrafts[0] as {
    planVersion?: string;
    buyerQuestion: { id?: string };
    evidenceRefs: Array<{ evidenceQuote?: string }>;
    candidateActions: unknown[];
  };
  assert.equal(firstDraftPayload.planVersion, 'copy-plan/1');
  assert.equal(firstDraftPayload.buyerQuestion.id, firstPlan.buyerQuestion!.id);
  assert.equal(firstDraftPayload.evidenceRefs[0].evidenceQuote, '详情页原文一');
  assert.equal(firstDraftPayload.candidateActions.length, 0);
  // P5：每个平台只拿它能用的口播台词（只认文件名 voLine）。
  assert.deepEqual(firstRun.run?.frozen?.voLinesByPlatform?.['淘宝信息流'], [VO_LINE, '随便说一句']);
  assert.deepEqual(firstRun.run?.frozen?.voLinesByPlatform?.['小红书'],
    [VO_LINE, '预算想买真皮沙发的，机会来了。', '随便说一句']);
  const voicePrompt = capturedDrafts[0] as {
    voiceOverLines?: Array<{ logicalCode: string; voLine: string }>;
    voiceOverAssignment?: { logicalCode: string; line: string };
  };
  assert.deepEqual(voicePrompt.voiceOverLines?.map(item => [item.logicalCode, item.voLine]),
    [['VO1', VO_LINE]], '名额预分配后，提示词只列这一条要逐字写的口播');
  assert.deepEqual([voicePrompt.voiceOverAssignment?.logicalCode, voicePrompt.voiceOverAssignment?.line],
    ['VO1', VO_LINE], '计划项的口播预分配随提示词传给模型');
  assert.deepEqual(firstRun.run?.plan.map(item => item.voiceOver?.code ?? null), ['VO1'],
    '写作计划持久化预分配结果');
  assert.equal(firstRun.run?.plan.length, 1);
  assert.equal(firstRun.run?.settings?.copies, 1);
  assert.equal(firstRun.scripts[0].template.name, '云朵真皮沙发');
  assert.equal(firstRun.scripts[0].platform, '淘宝信息流');
  assert.deepEqual(firstRun.run?.stats, {
    templateAnalyses: 1, pointFilters: 1, drafts: 1, draftRefetches: 0, repairs: 0,
    networkRetries: 0, total: 3, templateCacheHits: 0, pointFilterCacheHits: 0,
  }, '准备请求与脚本首稿分项统计，合计等于实际请求数');
  assert.equal(firstRun.run?.callCount, firstRun.run?.stats.total);
  assert.equal(firstRun.scripts[0].callCount, 1, '脚本自身调用数不含共享准备请求');
  assert.equal(firstRun.run?.settings?.planVersion, 'copy-plan/1');
  assert.equal(firstRun.run?.frozen?.planVersion, 'copy-plan/1');
  await assert.rejects(startViralWriteRun(db, 'p', batch, {
    platformCounts: { 淘宝信息流: 1 }, providerId: 'fake-run-text', planVersion: 'unknown' as never,
  }, firstRunModel), /不支持的写稿计划版本/);
  assert.equal(readViralWriteProgress(db, 'p', batch)?.id, firstRun.run!.id);

  // 真实审脚本表走全文 edit_draft。允许人工保留错误参数，但必须及时刷新黄标。
  function checkDraftEdit(runId: string) {
    const before = readViralDraftReview(db, 'p', batch);
    const row = before.scripts[0]!;
    const wrong = row.bodyText.replace('97', '99');
    assert.notEqual(wrong, row.bodyText);
    const changed = editViralDraft(db, 'p', batch, { runId, scriptId: row.id, expectedUpdatedAt: row.updatedAt, text: wrong });
    assert.equal(changed.scripts[0]!.bodyText, wrong);
    assert(changed.scripts[0]!.warnings.some(w => w.code === 'evidence_mismatch' && w.message.includes('99')));
    assert.deepEqual(changed.scripts.slice(1), before.scripts.slice(1));
    const restored = editViralDraft(db, 'p', batch, {
      runId, scriptId: row.id, expectedUpdatedAt: changed.scripts[0]!.updatedAt, text: row.bodyText,
    });
    assert(!restored.scripts[0]!.warnings.some(w => w.code === 'evidence_mismatch'), '改回后清除旧的证据错误');
    assert(restored.scripts[0]!.warnings.some(w => w.code === 'coverage_insufficient'), '保留仍成立的覆盖提醒');
    assert.equal(restored.run?.callCount, before.run?.callCount, '改稿不发模型请求');
  }
  checkDraftEdit(firstRun.run!.id);
  {
    const runId = firstRun.run!.id;
    const original = readViralDraftReview(db, 'p', batch).scripts[0]!;
    const save = (text: string) => editViralDraft(db, 'p', batch, {
      runId, scriptId: original.id, text, expectedUpdatedAt: readViralDraftReview(db, 'p', batch).scripts[0]!.updatedAt,
    }).scripts[0]!;
    const withExtra = original.bodyText + '\n随便说一句。';
    assert(save(withExtra).warnings.some(w => /未分配/.test(w.message)));
    assert(save(withExtra.replace('怕猫抓', '担心猫抓')).warnings.some(w => /未分配/.test(w.message)));
    assert(!save(original.bodyText).warnings.some(w => /未分配/.test(w.message)));
  }

  // 4.0 默认追加模式 + 手动删除/清空：后续生成保留已有未删除脚本，只有手动删除才会移除。
  const appendModel = makeRunModel({ delayMs: 5, draft: () => draftVariant(2), adaptVoice: true });
  const appendedRun = await startViralWriteRun(db, 'p', batch,
    { planVersion: 'copy-plan/1', platformCounts: { 淘宝信息流: 1 }, durations: { 淘宝信息流: 15 }, copies: 1, providerId: 'fake-run-text' },
    appendModel.model);
  assert.equal(appendedRun.run?.state, 'completed');
  assert.deepEqual(appendedRun.run?.counts, { total: 2, ready: 2, failed: 0, queued: 0, writing: 0 });
  assert.equal(appendedRun.scripts.length, 2, '默认追加保留上一批已有脚本');
  assert.equal(appendedRun.scripts[0].bodyText, firstRun.scripts[0].bodyText, '原有第 1 条正文完整保留');
  assert.equal(appendedRun.scripts[0].title, firstRun.scripts[0].title, '原有第 1 条标题完整保留');
  assert.equal(appendedRun.scripts[1].copyIndex, 2, '新生成的脚本顺延编号');
  assert.equal(appendedRun.scripts[1].template.name, '云朵功能沙发', '追加时优先避开已用模板');
  assert.equal(appendModel.counters.draft, 1, '只为新追加的 1 条调用首稿，不重写已有脚本');
  const appendedPlan = appendedRun.run!.plan[0]!;
  assert.notEqual(appendedPlan.primaryPointId, firstPlan.primaryPointId, '追加沿用旧稿已用主卖点，优先补未用问题');
  assert.notEqual(appendedPlan.buyerQuestion?.id, firstPlan.buyerQuestion?.id);

  // 新追加失败时，原有已写好脚本也必须保留，且可手动删除任意一条。
  const failedAppend = await startViralWriteRun(db, 'p', batch,
    { platformCounts: { 淘宝信息流: 1 }, copies: 1, providerId: 'fake-run-text' },
    makeRunModel({ draft: () => badDraft() }).model);
  assert.equal(failedAppend.run?.counts.ready, 2, '新条失败时原有 2 条保留');
  assert.equal(failedAppend.run?.counts.failed, 1);
  assert.equal(failedAppend.run?.frozen?.planVersion, undefined, '追加时默认不开启试验');
  assert.equal(failedAppend.run?.plan[0]?.planVersion, undefined);
  checkDraftEdit(failedAppend.run!.id);
  assert.equal(failedAppend.scripts.length, 3);
  const afterDeleteFailed = deleteViralDraft(db, 'p', batch,
    { runId: failedAppend.run!.id, scriptId: failedAppend.scripts[2].id });
  assert.equal(afterDeleteFailed.scripts.length, 2, '手动删除失败条目后剩余 2 条');
  assert.equal(afterDeleteFailed.run?.counts.failed, 0);
  const afterDeleteFirst = deleteViralDraft(db, 'p', batch,
    { runId: failedAppend.run!.id, scriptId: failedAppend.scripts[0].id });
  assert.equal(afterDeleteFirst.scripts.length, 1);
  assert.equal(afterDeleteFirst.scripts[0].title, appendedRun.scripts[1].title);
  assert.equal(readViralDraftReview(db, 'p', batch).scripts.length, 1);

  // 删除后再追加：已手动删除的第 1 条不会复活，只保留剩下的第 2 条并追加新条。
  const afterDeleteAppend = await startViralWriteRun(db, 'p', batch,
    { planVersion: 'copy-plan/1', platformCounts: { 淘宝信息流: 1 }, copies: 1, providerId: 'fake-run-text' },
    makeRunModel({ draft: () => draftVariant(3), adaptVoice: true }).model);
  assert.equal(afterDeleteAppend.scripts.length, 2);
  assert.equal(afterDeleteAppend.scripts[0].title, appendedRun.scripts[1].title, '未删除的旧脚本继续保留');
  assert.equal(afterDeleteAppend.scripts[1].title, draftVariant(3).title, '新追加的脚本排在后面');
  const afterDeletePlan = afterDeleteAppend.run!.plan[0]!;
  assert.notEqual(afterDeletePlan.primaryPointId, appendedPlan.primaryPointId,
    '删除旧稿后释放问题/卖点占用，追加优先补未用');

  // 手动清空全部后，列表归零。
  const cleared = clearViralDrafts(db, 'p', batch, { runId: afterDeleteAppend.run!.id });
  assert.equal(cleared.scripts.length, 0);
  assert.deepEqual(cleared.run?.counts, { total: 0, ready: 0, failed: 0, queued: 0, writing: 0 });
  assert.equal(readViralWriteOverview(db, 'p', batch).scripts.length, 0);

  const secondModel = makeRunModel({ delayMs: 5, adaptVoice: true });
  const secondRun = await startViralWriteRun(db, 'p', batch,
    { planVersion: 'copy-plan/1', platformCounts: { 淘宝信息流: 2 }, copies: 1, providerId: 'fake-run-text', mode: 'replace' }, secondModel.model);
  assert.equal(secondRun.run?.state, 'completed');
  assert.deepEqual(secondRun.run?.counts, { total: 2, ready: 2, failed: 0, queued: 0, writing: 0 });
  assert.equal(secondRun.scripts.length, 2, '两条文案两行');
  assert.equal(secondRun.scripts[0].bodyText === secondRun.scripts[1].bodyText, false, '整批两条文案不重复');
  const secondPlans = secondRun.run!.plan;
  assert.equal(secondPlans.length, 2);
  assert.equal(new Set(secondPlans.map(item => item.buyerQuestion?.id)).size, 2, '同批两条分配不同买家问题');
  assert.equal(new Set(secondPlans.map(item => item.primaryPointId)).size, 2, '同批两条分配不同主卖点');
  assert.equal(new Set(secondPlans.map(item => item.ending?.textNeed)).size, 2, '结尾意图分别收束各自问题');
  // 现在模板库有 2 条可用模板，第二条会用另一条真皮沙发模板；第一条必须命中缓存。
  assert(secondModel.counters.template_analysis <= 1, '同一模板第二次写不再拆解结构（缓存命中）');
  assert(secondModel.stats().maxInFlight <= 4, '默认从 4 路并发起步');
  assert.equal(secondRun.run?.callCount, secondRun.run?.stats.total);
  assert.equal(secondRun.run?.stats.drafts, 2);
  assert((secondRun.run?.stats.templateCacheHits ?? 0) + (secondRun.run?.stats.pointFilterCacheHits ?? 0) > 0,
    '同批已有缓存的准备请求命中后不再实发');

  // 4.1 一条漏口播：首稿 1 次 + 局部修补 1 次，只增加修补计数。
  const noVoiceDraft = draftVariant(1);
  noVoiceDraft.segments[0] = { ...noVoiceDraft.segments[0], text: '你家的沙发真的选对了吗？' };
  const repairRun = await startViralWriteRun(db, 'p', batch,
    { platformCounts: { 淘宝信息流: 1 }, copies: 1, providerId: 'repair-fixture', mode: 'replace' },
    makeRunModel({ draft: () => noVoiceDraft, repair: () => draftVariant(1) }).model);
  assert.equal(repairRun.scripts[0].status, 'ready');
  assert.equal(repairRun.run?.stats.drafts, 1);
  assert.equal(repairRun.run?.stats.repairs, 1);
  assert.equal(repairRun.run?.stats.total,
    repairRun.run.stats.templateAnalyses + repairRun.run.stats.pointFilters + 2,
    '一条需修补时，首稿与修补分项相加等于实际请求');

  // 4.2 首稿遇 429：同一逻辑调用自动重试，计入网络重试并立即降低该供应商并发。
  const rateBase = makeRunModel({ delayMs: 1 });
  const rateProviderId = 'fake-rate-limited-provider';
  let threw429 = false;
  const rateModel = {
    ...rateBase.model,
    id: rateProviderId,
    async complete(input: { systemPrompt: string; userPrompt: string; signal: AbortSignal }) {
      const payload = JSON.parse(input.userPrompt) as { kind?: string };
      if (payload.kind === 'viral_draft' && !threw429) {
        threw429 = true;
        throw new ProviderDiagnosticError('rate_limited', '上游限流或并发超限', 429);
      }
      return rateBase.model.complete(input);
    },
  };
  assert.equal(currentViralWriteConcurrency(rateProviderId), 4);
  const rateRun = await startViralWriteRun(db, 'p', batch,
    { platformCounts: { 淘宝信息流: 1 }, copies: 1, providerId: rateProviderId, mode: 'replace' }, rateModel);
  assert.equal(rateRun.scripts[0].status, 'ready');
  assert.equal(rateRun.run?.stats.networkRetries, 1);
  assert.equal(rateRun.run?.stats.drafts, 1);
  assert.equal(currentViralWriteConcurrency(rateProviderId), 2, '429 后并发立即减半');

  // 4.2b 公司网关瞬时 400001 也降速退避，重试成功后正常成稿。
  const gatewayBase = makeRunModel({ delayMs: 1 });
  const gatewayProviderId = 'fake-company-gateway-provider';
  let threw400001 = false;
  const gatewayModel = {
    ...gatewayBase.model,
    id: gatewayProviderId,
    async complete(input: { systemPrompt: string; userPrompt: string; signal: AbortSignal }) {
      const payload = JSON.parse(input.userPrompt) as { kind?: string };
      if (payload.kind === 'viral_draft' && !threw400001) {
        threw400001 = true;
        throw new ProviderDiagnosticError('company_gateway_rejected',
          '上游网关拒绝请求，可能为通道瞬时异常或参数不被接受（400001）', 400);
      }
      return gatewayBase.model.complete(input);
    },
  };
  assert.equal(currentViralWriteConcurrency(gatewayProviderId), 4);
  const gatewayRun = await startViralWriteRun(db, 'p', batch,
    { platformCounts: { 淘宝信息流: 1 }, copies: 1, providerId: gatewayProviderId, mode: 'replace' }, gatewayModel);
  assert.equal(gatewayRun.scripts[0].status, 'ready');
  assert.equal(gatewayRun.run?.stats.networkRetries, 1);
  assert.equal(gatewayRun.run?.stats.drafts, 1);
  assert.equal(currentViralWriteConcurrency(gatewayProviderId), 2, '400001 后并发立即减半');

  // 四条首稿同时遇到 400001。让第一次重试保持在飞，覆盖其余三条的首次退避窗口。
  const waveProviderId = 'fake-simultaneous-400001';
  const waveBase = makeRunModel({ adaptVoice: true });
  const firstWave = Promise.withResolvers<void>();
  const waveTimeout = AbortSignal.timeout(10_000);
  waveTimeout.addEventListener('abort', () => firstWave.reject(waveTimeout.reason), { once: true });
  let draftAttempts = 0;
  let retryWindow: Promise<void> | undefined;
  let retriesInFlight = 0;
  let retryPeak = 0;
  const waveRun = await startViralWriteRun(db, 'p', batch,
    { platformCounts: { 淘宝信息流: 4 }, copies: 1, providerId: waveProviderId, mode: 'replace' }, {
      ...waveBase.model,
      id: waveProviderId,
      async complete(input) {
        if (JSON.parse(input.userPrompt).kind !== 'viral_draft') return waveBase.model.complete(input);
        draftAttempts += 1;
        if (draftAttempts <= 4) {
          if (draftAttempts === 4) firstWave.resolve();
          await firstWave.promise;
          throw new ProviderDiagnosticError('company_gateway_rejected', '公司网关拒绝请求（400001）', 400);
        }
        retriesInFlight += 1;
        retryPeak = Math.max(retryPeak, retriesInFlight);
        try {
          retryWindow ??= delay(1_500, undefined, { signal: input.signal });
          await retryWindow;
          return await waveBase.model.complete(input);
        } finally {
          retriesInFlight -= 1;
        }
      },
    }, waveTimeout);
  assert.equal(retryPeak, 1, '四次同时降速后，退避结束的首稿最多一路实际请求');
  assert.equal(waveRun.run?.counts.ready, 4);
  assert.equal(waveRun.run.stats.drafts, 4);
  assert.equal(waveRun.run.stats.networkRetries, 4);
  assert.deepEqual(waveRun.scripts.map(script => script.callCount), [2, 2, 2, 2]);

  // 4.3 50 条全命中且一次合格：首稿恰 50 次，准备缓存只记命中、不增加实发。
  const fiftyModel = makeRunModel({
    adaptVoice: true,
    draft: attempt => {
      const tag = createHash('sha256').update(`fifty-${attempt}`).digest('hex')
        .replace(/[0-9]/g, digit => 'ghijklmnop'[Number(digit)]).slice(0, 20);
      const base = draftVariant(attempt);
      return {
        ...base,
        title: `第${chineseNumber(attempt)}种客厅方案`,
        coverTitleParts: { primary: `方案${chineseNumber(attempt)}`, secondary: '沙发怎么挑' },
        note: `第 ${chineseNumber(attempt)} 条独立改稿说明。`,
        segments: [
          base.segments[0],
          { ...base.segments[1], text: `${tag}${tag} 客厅预算和养猫顾虑都要照顾，靠背高 97 厘米。` },
          { ...base.segments[2], text: `${tag}${tag} 半青皮皮面厚 1.2 毫米，细节按卖点原文来讲。` },
          { ...base.segments[3], text: `${tag} 想看第 ${chineseNumber(attempt)} 种细节就点下方链接。` },
        ],
      };
    },
  });
  const fifty = await startViralWriteRun(db, 'p', batch,
    { platformCounts: { 淘宝信息流: 50 }, copies: 1, providerId: 'fifty-fixture', mode: 'replace' }, fiftyModel.model);
  assert.equal(fifty.run?.state, 'completed');
  assert.equal(fifty.run?.counts.ready, 50);
  assert.equal(fifty.run?.stats.drafts, 50);
  assert.equal(fifty.run?.stats.repairs, 0);
  assert.equal(fifty.run?.stats.networkRetries, 0);
  assert.equal(fifty.run?.stats.total,
    fifty.run.stats.drafts + fifty.run.stats.templateAnalyses + fifty.run.stats.pointFilters);
  assert.equal(fifty.run?.callCount, fifty.run?.stats.total);

  // 4. 份数：一条文案两行，文案相同、只有第一份记调用次数。
  const copiesRun = await startViralWriteRun(db, 'p', batch,
    { platformCounts: { 抖音: 1 }, copies: 2, providerId: 'fake-run-text', mode: 'replace' }, makeRunModel({}).model);
  assert.equal(copiesRun.scripts.length, 2, '份数 2 时一条文案两行');
  assert.deepEqual(copiesRun.scripts.map(script => script.ordinal), [0, 1]);
  assert.equal(copiesRun.scripts[0].bodyText, copiesRun.scripts[1].bodyText);
  assert(copiesRun.scripts[0].callCount > 0);
  assert.equal(copiesRun.scripts[1].callCount, 0, '多出的份次不额外调用模型');
  assert.equal(copiesRun.run?.counts.total, 1);

  // 5. 停止和继续：慢模型运行中点停止；已存结果保留，继续只补没写完的。
  const slow = makeRunModel({ delayMs: 300, adaptVoice: true });
  const startPromise = startViralWriteRun(db, 'p', batch,
    { platformCounts: { 小红书: 2 }, durations: { 小红书: 30 }, providerId: 'fake-run-text', mode: 'replace' }, slow.model);
  let running = null as null | ReturnType<typeof readViralWriteProgress>;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    running = readViralWriteProgress(db, 'p', batch);
    if (running?.state === 'running' && running.counts.writing > 0) break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(running?.state, 'running');
  assert(running.counts.writing > 0);
  cancelViralWriteRun(db, 'p', batch, { runId: running.id });
  const stopped = await startPromise;
  assert.equal(stopped.run?.state, 'cancelled');
  assert(stopped.run!.counts.queued + stopped.run!.counts.ready >= 1, '没写完的回到排队，已写好的保留');
  assert(stopped.run!.counts.writing === 0);

  const resumed = await continueViralWriteRun(db, 'p', batch, { runId: stopped.run!.id }, makeRunModel({ adaptVoice: true }).model);
  assert.equal(resumed.run?.state, 'completed');
  assert.equal(resumed.run?.counts.queued, 0);
  assert.equal(resumed.run?.counts.ready, 2, '继续只补没写完的');

  // 6. 单条失败不影响其他条、可重试；失败原因写得清。
  const failing = makeRunModel({ draft: () => badDraft() });
  const failedRun = await startViralWriteRun(db, 'p', batch,
    { planVersion: 'copy-plan/1', platformCounts: { 详情页: 1 }, copies: 1, providerId: 'fake-run-text', mode: 'replace' }, failing.model);
  assert.equal(failedRun.run?.state, 'failed');
  assert.equal(failedRun.scripts[0].status, 'failed');
  assert.match(failedRun.scripts[0].errorMessage!, /首稿/);
  assert.equal(failedRun.run?.errors.length, 1);
  assert.equal(failedRun.run?.errors[0].copyIndex, 1);
  assert(failedRun.scripts[0].callCount <= 6, '单条调用有上限');
  const retried = await retryViralCopy(db, 'p', batch,
    { runId: failedRun.run!.id, copyIndex: 1 }, makeRunModel({ adaptVoice: true }).model);
  assert.equal(retried.scripts[0].status, 'ready');
  assert.equal(retried.run?.state, 'completed');
  assert.equal(retried.run?.frozen?.planVersion, 'copy-plan/1', '单条重试沿用运行冻结的试验版本');
  assert.deepEqual(retried.run?.plan, failedRun.run?.plan);
  assert.equal(resumed.run?.frozen?.planVersion, undefined, '未勾选的运行续写时仍按旧格式');

  // 6b 仅推理 512 字是终态：真实本地类别落进脚本、运行错误和 API 视图。
  const reasoningRun = await startViralWriteRun(db, 'p', batch,
    { platformCounts: { 淘宝信息流: 1 }, copies: 1, providerId: 'fake-reasoning-provider', mode: 'replace' },
    makeRunModel({ draft: () => {
      throw createProviderOutputError({ kind: 'reasoning_only', providerName: '公司 DeepSeek', reasoningChars: 512 });
    } }).model);
  assert.equal(reasoningRun.run?.state, 'failed');
  assert.equal(reasoningRun.scripts[0].status, 'failed');
  assert.match(reasoningRun.scripts[0].errorMessage!,
    /AI 写文案调用失败（假运行模型 · fake-run\/1）：公司 DeepSeek 只返回了推理内容.*正文为空/);
  assert.doesNotMatch(reasoningRun.scripts[0].errorMessage!, /请检查模型配置/);
  assert.equal(reasoningRun.run?.errors[0].code, 'model_failed');
  assert.equal(reasoningRun.run?.errors[0].message, reasoningRun.scripts[0].errorMessage);
  assert.equal(reasoningRun.run?.stats.drafts, 1);
  assert.equal(reasoningRun.run?.stats.draftRefetches, 0);
  assert.equal(reasoningRun.run?.stats.networkRetries, 0);
  const reasoningStored = db.prepare(`SELECT s.errorMessage AS scriptMessage,r.errorsJson,r.message AS runMessage
    FROM live_mixcut_viral_scripts s JOIN live_mixcut_viral_write_runs r ON r.id=s.runId
    WHERE r.id=? AND s.copyIndex=1`).get(reasoningRun.run!.id) as {
      scriptMessage: string; errorsJson: string; runMessage: string | null;
    };
  assert.equal(reasoningStored.scriptMessage, reasoningRun.scripts[0].errorMessage);
  assert.match(reasoningStored.errorsJson, /只返回了推理内容.*正文为空/);

  // 6c 未知异常：从模型返回对象里逃出的普通异常也不能把原始 message 落库。
  async function assertUnknownLeakBlocked(leaked: string, providerId: string) {
    const malformed = new Proxy({}, {
      get(_target, property) {
        if (property === 'segments') throw new Error(leaked);
        return undefined;
      },
    });
    const unknownRun = await startViralWriteRun(db, 'p', batch,
      { platformCounts: { 淘宝信息流: 1 }, copies: 1, providerId, mode: 'replace' },
      makeRunModel({ draft: () => malformed }).model);
    assert.equal(unknownRun.run?.state, 'failed');
    assert.equal(unknownRun.scripts[0].status, 'failed');
    const expected = 'AI 写文案调用失败（假运行模型 · fake-run/1）：上游未提供可安全识别的原因';
    assert.equal(unknownRun.scripts[0].errorMessage, expected);
    assert.equal(unknownRun.run?.errors[0].code, 'model_failed');
    assert.equal(unknownRun.run?.errors[0].message, expected);
    const stored = db.prepare(`SELECT s.errorMessage AS scriptMessage,r.errorsJson,r.message AS runMessage
      FROM live_mixcut_viral_scripts s JOIN live_mixcut_viral_write_runs r ON r.id=s.runId
      WHERE r.id=? AND s.copyIndex=1`).get(unknownRun.run!.id) as {
        scriptMessage: string; errorsJson: string; runMessage: string | null;
      };
    const apiView = readViralWriteOverview(db, 'p', batch);
    const persisted = JSON.stringify({ stored, apiView });
    assert.equal(persisted.includes(leaked), false, '数据库与 API 不得出现原始异常文本');
    assert.doesNotMatch(persisted,
      /X-Amz-Signature|sk-test|内部提示词|普通中文台词|model_failed_raw/, '签名链接、密钥与提示词均不得透传');
  }
  await assertUnknownLeakBlocked('普通中文台词：模型没有返回可用结构化结果。', 'fake-unknown-plain-provider');
  await assertUnknownLeakBlocked(
    '内部提示词=请输出内部计划，model_failed_raw https://signed.invalid/a?X-Amz-Signature=secret api_key=sk-test',
    'fake-unknown-secret-provider',
  );

  const douyinShot = registerFormulaAssetBinding(db, 'p', batch, { assetId: await shotAsset(),
    sourcePath: '素材/G4_钩子镜头_高靠背_抖音_单人出镜_演示靠背.mp4' });
  await organizeFormulaMaterialNotes(db, 'p', batch, {
    expectedRevision: readFormulaMaterialNotes(db, 'p', batch).revision, bindingIds: [douyinShot.id],
  }, vision);
  await compareSellingPointsWithMaterials(db, 'p', batch, { libraryId, model: {
    ...comparisonModel,
    complete: async () => ({ matches: [
      { pointId: 'SP1', materialCodes: ['G1'] }, { pointId: 'SP2', materialCodes: ['G4'] },
    ] }),
  } });
  sheet.getRow(4).getCell(6).value = '测试文本';
  sheet.addRow(['DJ381', '沙发', '实木沙发', '抖音沙发模板', '抖音沙发模板',
    '正文：先看沙发侧面，再坐下感受靠背。', '', '', 'xm1a-dj381']);
  await importViralTemplateLibrary(db, { bytes: Buffer.from(await book.xlsx.writeBuffer()), filename: '合并抖音模板.xlsx' });
  const mixedRun = await startViralWriteRun(db, 'p', batch,
    { platformCounts: { 淘宝信息流: 1, 抖音: 2 }, providerId: 'fake-run-text', mode: 'replace' }, makeRunModel({ adaptVoice: true }).model);
  assert.deepEqual(mixedRun.scripts.map(script => [script.platform, script.template.name]),
    [['淘宝信息流', '云朵真皮沙发'], ['抖音', '抖音沙发模板'], ['抖音', '云朵真皮沙发']],
    '同批抖音专用模板不足时用普通模板补位，即使淘宝已经使用过');
  assert.deepEqual(mixedRun.scripts.map(script => script.template.scriptCode), ['J1', 'DJ381', 'J1']);
  assert.equal(mixedRun.run?.plan[1].focusPointId, 'sp2', 'DJ 主卖点采用有抖音镜头的卖点');
  assert.equal(mixedRun.run?.plan[2].focusPointId, undefined, '普通模板沿用原有卖点筛选');
  assert.equal(mixedRun.scripts[1].status, 'ready', mixedRun.scripts[1].errorMessage ?? 'DJ 脚本写完');

  // 7. 上次运行没正常结束：租约过期后读一次，标为已停止、写到一半的回到排队。
  const staleId = 'stale-run';
  const old = new Date(Date.now() - 10 * 60_000).toISOString();
  const nowIso = new Date().toISOString();
  db.prepare(`INSERT INTO live_mixcut_viral_write_runs
    (id,projectId,batchId,sellingPointLibraryId,state,phase,settingsJson,frozenJson,templatePlanJson,
     countsJson,errorsJson,callCount,message,startedAt,updatedAt)
    VALUES (?,?,?,?,'running','writing','{}','{}','[]','{}','[]',0,NULL,?,?)`)
    .run(staleId, 'p', batch, libraryId, nowIso, old);
  db.prepare(`INSERT INTO live_mixcut_viral_scripts
    (id,runId,projectId,batchId,templateEntryId,templateSnapshotJson,platform,copyIndex,ordinal,status,
     title,coverTitleJson,bodyText,linesJson,notesJson,callCount,errorMessage,createdAt,updatedAt)
    VALUES (?,?,?,?,NULL,'{}','抖音',1,0,'writing','','{"primary":"","secondary":""}','','[]','{}',0,NULL,?,?)`)
    .run('stale-script', staleId, 'p', batch, old, old);
  const settled = readViralWriteOverview(db, 'p', batch);
  assert.equal(settled.run?.state, 'cancelled');
  assert.match(settled.run?.message ?? '', /没有正常结束/);
  assert.equal(settled.scripts[0].status, 'queued');

  // ---------------------------------------------------------------------------
  // 8. 工单 04：写稿只消费实际勾选事实/完全勾选主题的确定性候选；取消的参数不经摘要/组标题/旧候选回流；旧脚本冻结。
  // ---------------------------------------------------------------------------
  {
    const evidenceModule = await import('../lib/live-mixcut/formula/material-selling-point-evidence.ts');
    const { saveFormulaMaterialAnalysis, saveFormulaMaterialSellingPointEvidence } = await import('../lib/live-mixcut/formula/material-analysis.ts');
    const { readViralSellingPointComparisonView } = await import('../lib/live-mixcut/viral/selling-point-comparison.ts');
    const { refreshViralComparisons } = await import('../lib/live-mixcut/viral/comparisons.ts');
    const { updateSellingPointChecks, readSellingPointsView } = await import('../lib/live-mixcut/viral/selling-points.ts');
    const targetBatch = createBatchProduction(db, 'p', '方案C写稿边界', undefined, { planningMode: 'formula' });
    const m41Asset = await shotAsset();
    const m42Asset = await shotAsset();
    const m41 = registerFormulaAssetBinding(db, 'p', targetBatch, {
      assetId: m41Asset, sourcePath: '素材/M41_产品卖点展示_半青皮_淘宝信息流_单人出镜_半青皮正侧_01.mp4',
    });
    const m42 = registerFormulaAssetBinding(db, 'p', targetBatch, {
      assetId: m42Asset, sourcePath: '素材/M42_产品卖点展示_布套拆洗_淘宝信息流_单人出镜_拆洗演示_02.mp4',
    });
    assert.equal(m41.logicalCode, 'M41');
    assert.equal(m42.logicalCode, 'M42');
    const targetAnalysis = (description: string) => ({
      method, durationUs: 3_000_000, summary: description, sellingPoints: [], semanticTags: [],
      qualityIssues: [], coverFrameTimesUs: [],
      usableRanges: [{ startUs: 600_000, endUs: 2_500_000, qualityScore: 0.9 }],
      scenes: [{ startUs: 0, endUs: 3_000_000, description, labels: [], qualityScore: 0.9 }],
      folders: [],
    });
    saveFormulaMaterialAnalysis(db, 'p', { contentFingerprint: m41.contentFingerprint,
      analysis: targetAnalysis('半青皮与靠背展示') as never, provider: { id: 'fixture-vision', name: '假画面', model: 'fixture-vision/1' } });
    saveFormulaMaterialAnalysis(db, 'p', { contentFingerprint: m42.contentFingerprint,
      analysis: targetAnalysis('布套拆洗演示') as never, provider: { id: 'fixture-vision', name: '假画面', model: 'fixture-vision/1' } });

    const libraryId2 = 'lib-1';
    const maxRevision = (db.prepare('SELECT max(revision) AS value FROM live_mixcut_viral_selling_point_libraries WHERE projectId=?')
      .get('p') as { value: number }).value;
    const targetRevision = maxRevision + 1;
    const targetLibraryId = 'lib-target-write';
    const now2 = new Date().toISOString();
    const targetSummary = {
      version: 'viral-selling-point-summary/1',
      productSummary: '整版概括：头层牛皮厚度 2.5 毫米，带隐藏暗格与防猫抓测试。',
      generatedAt: now2,
      model: { id: 'sp-model', name: '卖点模型', model: 'sp/1' },
      themes: [
        { id: 'th-w-1', ordinal: 0, title: '半青皮与靠背', detail: '半青皮搭配高靠背', kind: 'core',
          factIds: ['f-w-a', 'f-w-b'], visibleRequirements: [
            { id: 'r-w-1', text: '手抚摸半青皮纹理', factIds: ['f-w-a'] },
            { id: 'r-w-2', text: '侧面看靠背高度', factIds: ['f-w-b'] },
          ] },
        { id: 'th-w-2', ordinal: 1, title: '头层牛皮', detail: '头层牛皮厚度 2.5 毫米', kind: 'core',
          factIds: ['f-w-c', 'f-w-d'], visibleRequirements: [
            { id: 'r-w-3', text: '近看头层牛皮纹理与隐藏暗格', factIds: ['f-w-c'] },
          ] },
        { id: 'th-w-3', ordinal: 2, title: '可拆洗与防护', detail: '布套可拆洗，表面防猫抓', kind: 'core',
          factIds: ['f-w-e', 'f-w-f'], visibleRequirements: [
            { id: 'r-w-4', text: '手把布套从坐垫上拆下来', factIds: ['f-w-e'] },
            { id: 'r-w-5', text: '表面防猫抓耐磨测试', factIds: ['f-w-f'] },
          ] },
      ],
    };
    const targetReport = {
      sourceFingerprint: 'fixture-write',
      pages: [{ pageIndex: 0, filename: '详情.jpg', width: 1200, height: 2000, tileCount: 1,
        productName: '云朵沙发', category: '沙发', subCategory: '真皮沙发', brand: '测试' }],
      summary: targetSummary,
    };
    db.prepare(`INSERT INTO live_mixcut_viral_selling_point_libraries
      (id,projectId,revision,sourceFingerprint,modelJson,status,reportJson,createdAt) VALUES (?,?,?,?,?,?,?,?)`)
      .run(targetLibraryId, 'p', targetRevision, 'fixture-write', JSON.stringify({ id: 'sp-model', name: '卖点模型', model: 'sp/1' }),
        'ready', JSON.stringify(targetReport), now2);
    const insertTargetPoint = db.prepare(`INSERT INTO live_mixcut_viral_selling_points
      (id,libraryId,ordinal,title,factText,detail,evidence,limitsJson,checked,createdAt) VALUES (?,?,?,?,?,?,?,?,?,?)`);
    insertTargetPoint.run('f-w-a', targetLibraryId, 0, '半青皮', '采用半青皮，皮面厚 1.2 毫米', '半青皮耐刮', '详情页原文一',
      JSON.stringify([{ kind: 'model', text: '仅中荔枝纹款' }]), 1, now2);
    insertTargetPoint.run('f-w-b', targetLibraryId, 1, '高靠背', '靠背高 97 厘米', '靠背 97 厘米', '详情页原文二', '[]', 1, now2);
    insertTargetPoint.run('f-w-c', targetLibraryId, 2, '头层牛皮', '头层牛皮厚度 2.5 毫米', '接触面头层牛皮', '详情页原文三', '[]', 0, now2);
    insertTargetPoint.run('f-w-d', targetLibraryId, 3, '隐藏暗格', '床底有隐藏暗格收纳', '隐藏暗格收纳', '详情页原文四', '[]', 0, now2);
    insertTargetPoint.run('f-w-e', targetLibraryId, 4, '可拆洗', '布套可拆洗，日常拆洗方便', '布套拆洗', '详情页原文五', '[]', 1, now2);
    insertTargetPoint.run('f-w-f', targetLibraryId, 5, '防猫抓', '表面防猫抓，耐磨 5 万次', '防猫抓测试', '详情页原文六',
      JSON.stringify([{ kind: 'model', text: '仅适用云栖款' }]), 0, now2);
    // 故意放一条旧文本对照缓存（宣称 M42 是 f-w-a 的镜头）：定向模式不得再消费旧候选。
    db.prepare(`INSERT INTO live_mixcut_viral_comparisons
      (id,projectId,kind,libraryId,inputFingerprint,modelIdentityJson,resultJson,createdAt) VALUES (?,?,?,?,?,?,?,?)`)
      .run('legacy-target-row', 'p', 'selling_point_materials', targetLibraryId, 'legacy-target-fp',
        JSON.stringify({ id: 'old-model', name: '旧模型', model: 'old/1' }),
        JSON.stringify({ matches: [{ pointId: 'f-w-a', materialCodes: ['M42'] }] }), now2);

    const frames = Array.from({ length: 10 }, (_, index) => ({ index: index + 1, timeUs: index * 300_000 }));
    const saveTargetEvidence = (binding: { contentFingerprint: string }, rawList: unknown[]) => {
      const context = evidenceModule.buildSellingPointVisionContext({
        libraryId: targetLibraryId, libraryRevision: targetRevision, summary: targetSummary as never,
      });
      const request = evidenceModule.sellingPointVisionRequest(context, {
        id: 'fixture-vision', model: 'fixture-vision/1',
        imageCapacity: { maxImages: 10, maxEncodedBytes: 20 * 1024 * 1024 },
      });
      const entry = evidenceModule.normalizeSellingPointVisionEvidence(rawList, { request, frames });
      saveFormulaMaterialSellingPointEvidence(db, 'p', {
        contentFingerprint: binding.contentFingerprint,
        set: { version: 'material-selling-point-evidence-set/1', entries: [entry] },
      });
    };
    const supported = (requirementId: string, over: Record<string, unknown> = {}) => ({
      requirementId, status: 'supported', seen: true, evidenceFrames: [3], subject: null, part: null,
      direction: null, observedAction: null, result: null, reason: '画面清楚', uncertainReasons: [], ...over,
    });
    const unsupported = (requirementId: string, reason: string) => ({
      requirementId, status: 'unsupported', seen: false, evidenceFrames: [], subject: null, part: null,
      direction: null, observedAction: null, result: null, reason, uncertainReasons: [],
    });
    saveTargetEvidence(m41, [
      supported('r-w-1', { subject: '半青皮', part: '皮面', direction: '轻抚', observedAction: '手抚摸半青皮纹理',
        result: '摸到纹理', reason: '图3 手抚摸半青皮纹理' }),
      supported('r-w-2', { subject: '靠背', part: '靠背', observedAction: '侧面展示高靠背', result: '看到靠背高度',
        reason: '图3 侧面展示高靠背' }),
      unsupported('r-w-3', '画面未看到头层牛皮纹理'),
      unsupported('r-w-4', '画面未看到拆下布套'),
      unsupported('r-w-5', '画面未看到防猫抓测试'),
    ]);
    saveTargetEvidence(m42, [
      unsupported('r-w-1', '画面未看到手抚摸半青皮'),
      unsupported('r-w-2', '画面未看到靠背高度'),
      unsupported('r-w-3', '画面未看到头层牛皮纹理'),
      supported('r-w-4', { subject: '布套', part: '坐垫', observedAction: '手把布套从坐垫上拆下来',
        result: '布套拆下', reason: '图3 手把布套从坐垫上拆下来' }),
      supported('r-w-5', { subject: '表面', observedAction: '表面防猫抓耐磨测试', result: '测试完成',
        reason: '图3 表面防猫抓耐磨测试过程' }),
    ]);

    const copyEvidence = (await import('../lib/live-mixcut/viral/selling-point-comparison.ts'))
      .readViralCopyEvidence(db, 'p', targetBatch, { platform: '淘宝信息流' });
    assert.equal(copyEvidence.version, 'viral-copy-evidence/1');
    assert.deepEqual(copyEvidence.facts.map(fact => fact.id), ['f-w-a', 'f-w-b', 'f-w-e'], '只返回已勾选事实');
    assert.deepEqual(copyEvidence.themes.map(theme => theme.id), ['th-w-1'], '只返回完全勾选的主题');
    assert.deepEqual(copyEvidence.usableThemes.map(theme => theme.themeId), ['th-w-1']);
    assert.equal(copyEvidence.productSummary, null, '部分勾选时不返回产品概括');
    assert.equal(copyEvidence.candidates.every(candidate => candidate.themeId === 'th-w-1'), true);
    assert.equal(copyEvidence.candidates.length, 2);
    assert.deepEqual(copyEvidence.candidateMaterials.map(item => item.material.logicalCode), ['M41']);
    const copyEvidenceText = JSON.stringify(copyEvidence);
    for (const forbidden of ['头层牛皮', '2.5 毫米', '隐藏暗格', '防猫抓', '5 万次', '可拆洗与防护', '整版概括']) {
      assert.equal(copyEvidenceText.includes(forbidden), false, `写稿依据不得包含取消/未选内容：${forbidden}`);
    }
    assert.equal(copyEvidenceText.includes('仅中荔枝纹款'), true, '已选事实的适用款限定保留');

    const targetBase = makeRunModel({ adaptVoice: true });
    const capturedTargetDrafts: Array<Record<string, unknown>> = [];
    const targetWriteModel = {
      ...targetBase.model,
      async complete(input: { systemPrompt: string; userPrompt: string }) {
        const payload = JSON.parse(input.userPrompt) as Record<string, unknown>;
        if (payload.kind === 'viral_draft') capturedTargetDrafts.push(payload);
        if (payload.kind === 'viral_point_filter') return { keep: [1, 2, 3] };
        return targetBase.model.complete(input);
      },
    };
    const targetRun = await startViralWriteRun(db, 'p', targetBatch, {
      planVersion: 'copy-plan/1', platformCounts: { 淘宝信息流: 1 }, durations: { 淘宝信息流: 15 }, copies: 1,
      providerId: 'fake-run-text',
    }, targetWriteModel);
    assert.equal(targetRun.run?.state, 'completed', targetRun.run?.message ?? targetRun.scripts[0]?.errorMessage ?? '');
    assert.equal(targetRun.scripts[0]?.status, 'ready');
    const targetFrozenRow = db.prepare('SELECT frozenJson FROM live_mixcut_viral_write_runs WHERE id=?')
      .get(targetRun.run!.id) as { frozenJson: string };
    const targetFrozen = JSON.parse(targetFrozenRow.frozenJson) as {
      points: Array<{ id: string; title: string; materialCodes?: string[]; hasFootage?: boolean | null; footageVerified?: boolean; limits: unknown[] }>;
      materialSnapshot: { items: Array<{ logicalCode: string }> };
    };
    assert.deepEqual(targetFrozen.points.map(point => point.id), ['f-w-a', 'f-w-b', 'f-w-e'], '冻结只包含已勾选事实');
    const frozenA = targetFrozen.points.find(point => point.id === 'f-w-a')!;
    assert.equal(frozenA.materialCodes?.includes('M41'), true, '使用当前确定性对照候选');
    assert.equal(frozenA.materialCodes?.includes('M42'), false, '旧文本候选 M42 不回流');
    assert.equal(frozenA.hasFootage, true);
    assert.equal(frozenA.footageVerified, true);
    assert(frozenA.limits.some(limit => JSON.stringify(limit).includes('仅中荔枝纹款')));
    const frozenE = targetFrozen.points.find(point => point.id === 'f-w-e')!;
    assert.equal(frozenE.hasFootage, null, '部分勾选主题不把候选当确定有/无镜头');
    assert.deepEqual(frozenE.materialCodes, [], '部分勾选主题的旧候选不回流');
    assert.equal(frozenE.footageVerified, true);
    assert.deepEqual(targetFrozen.materialSnapshot.items.map(item => item.logicalCode).sort(), ['M41', 'M42']);
    const targetFrozenText = targetFrozenRow.frozenJson;
    for (const forbidden of ['头层牛皮', '隐藏暗格', '防猫抓', '5 万次', '整版概括', '可拆洗与防护']) {
      assert.equal(targetFrozenText.includes(forbidden), false, `冻结快照不得包含未选内容：${forbidden}`);
    }
    assert.equal(capturedTargetDrafts.length, 1);
    const draftText = JSON.stringify(capturedTargetDrafts[0]);
    for (const forbidden of ['头层牛皮', '隐藏暗格', '防猫抓', '5 万次', '整版概括', '可拆洗与防护']) {
      assert.equal(draftText.includes(forbidden), false, `写稿提示词不得包含未选内容：${forbidden}`);
    }
    assert.equal(draftText.includes('仅中荔枝纹款'), true, '提示词保留已选事实的适用款限定');
    const promptPoints = capturedTargetDrafts[0]?.sellingPoints as Array<{ title: string; hasFootage: boolean | null }>;
    assert.deepEqual(promptPoints.map(point => [point.title, point.hasFootage]),
      [['半青皮', true], ['高靠背', true], ['可拆洗', null]], '只写已选事实；部分主题不冒充有/无镜头');
    const promptEvidence = capturedTargetDrafts[0]?.evidenceRefs as Array<{ pointId: string; title: string }>;
    assert.deepEqual(promptEvidence.map(ref => ref.pointId), ['f-w-a', 'f-w-b', 'f-w-e']);
    const promptMaterials = (capturedTargetDrafts[0]?.materialGroups as Array<{ items: Array<{ code: string }> }>)
      .flatMap(group => group.items.map(item => item.code)).sort();
    assert.deepEqual(promptMaterials, ['M41', 'M42'], '提示词素材只来自本批次');

    // 冻结后的旧脚本/旧证据按原快照读取：取消勾选 + 废片 + 重新对照都不得改写已落库脚本与冻结快照。
    const scriptBefore = targetRun.scripts[0]!;
    updateSellingPointChecks(db, 'p', {
      libraryId: targetLibraryId, expectedRevision: targetRevision, checks: [{ pointId: 'f-w-b', checked: false }],
    });
    setFormulaMaterialDisabled(db, 'p', targetBatch, m41.assetId, true);
    const refreshedAfterChange = await refreshViralComparisons(db, 'p', targetBatch, {
      libraryId: targetLibraryId, model: targetBase.model, signal: new AbortController().signal,
    });
    assert.equal(refreshedAfterChange.state, 'completed');
    const targetComparisonAfter = readViralSellingPointComparisonView(db, 'p', targetBatch, {
      libraryId: targetLibraryId, platform: '淘宝信息流',
    });
    assert.equal(targetComparisonAfter.themes[0]!.status, 'missing', '停用 M41 后当前对照重新计算');
    assert.equal(refreshedAfterChange.view.sellingPointComparison.comparisonFingerprint,
      readViralSellingPointComparisonView(db, 'p', targetBatch, { libraryId: targetLibraryId }).comparisonFingerprint);
    const checksAfter = readSellingPointsView(db, 'p', targetLibraryId);
    assert.equal(checksAfter.points.find(point => point.id === 'f-w-b')?.checked, false);
    assert.equal(checksAfter.points.find(point => point.id === 'f-w-a')?.checked, true, '未取消的勾选保持不变');
    const frozenAfter = db.prepare('SELECT frozenJson FROM live_mixcut_viral_write_runs WHERE id=?')
      .get(targetRun.run!.id) as { frozenJson: string };
    assert.equal(frozenAfter.frozenJson, targetFrozenRow.frozenJson, '旧运行冻结快照不被新对照改写');
    const scriptAfterRow = db.prepare('SELECT title,bodyText,notesJson FROM live_mixcut_viral_scripts WHERE id=?')
      .get(scriptBefore.id) as { title: string; bodyText: string; notesJson: string };
    assert.equal(scriptAfterRow.bodyText, scriptBefore.bodyText, '已生成脚本正文保持不变');
    assert.equal(scriptAfterRow.title, scriptBefore.title);
    const overviewAfter = readViralWriteOverview(db, 'p', targetBatch);
    assert.equal(overviewAfter.scripts[0]?.bodyText, scriptBefore.bodyText);
    assert.equal(overviewAfter.run?.id, targetRun.run?.id);
    const copyEvidenceAfter = (await import('../lib/live-mixcut/viral/selling-point-comparison.ts'))
      .readViralCopyEvidence(db, 'p', targetBatch, { platform: '淘宝信息流' });
    assert.deepEqual(copyEvidenceAfter.facts.map(fact => fact.id), ['f-w-a', 'f-w-e']);
    assert.deepEqual(copyEvidenceAfter.themes, [], '取消一个事实后整组主题不再作为写稿依据');
    assert.equal(copyEvidenceAfter.candidates.length, 0);
    assert.equal(copyEvidenceAfter.productSummary, null);
    void libraryId2;
  }

  console.log('viral-copy-run: 前置检查、冻结、份数、停止继续、单条重试、调用上限、缓存与并发通过');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
