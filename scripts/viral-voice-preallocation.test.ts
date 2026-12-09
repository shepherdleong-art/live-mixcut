import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';

/**
 * 03 批量写脚本、追加生成与审脚本表补写按平台预分配口播名额。
 *
 * 真 SQLite、假文本模型（不调用任何真实收费模型）。断言只看对外可观察行为：
 * 写作计划里的预分配（readViralWriteOverview 的 plan）、落库的 notesJson.voiceOver、
 * 脚本正文、审脚本表视图与错误/计数。
 */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'viral-voice-prealloc-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY = 'fake-asr-key';
process.env.CREATIVE_STUDIO_VOLC_ASR_URL = 'https://asr-fixture.invalid/transcribe';
delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;
delete process.env.FINAL_EDIT_ALIGNMENT_MODEL;
const db = new Database(path.join(root, 'workbench.db'));

const L_OPEN = '开头这句口播先说客厅到底多大。';
const L_MID = '中段这句口播讲卖点的过程。';
const L_END = '结尾这句口播催你赶紧下单。';
const L_ANY = '随便一句口播放哪都行。';
const L_XHS = '这句口播只给小红书来用。';
const REF_TEXT = '开头先问：你家客厅是不是也不大？\n中间说：挑沙发那阵子，我跑了很多家店。\n结尾给理由：喜欢就早点下手。';

/** 口播素材夹具：编号、计划台词、平台标注、素材文件夹。 */
const VOICE_FIXTURES = {
  open: { code: 'VO1', line: L_OPEN, platforms: '全平台' as const, folders: ['speech_opening' as const] },
  mid: { code: 'VO2', line: L_MID, platforms: '全平台' as const, folders: ['selling_process' as const] },
  end: { code: 'VO3', line: L_END, platforms: '全平台' as const, folders: ['promo_ending' as const] },
  any: { code: 'VO4', line: L_ANY, platforms: '全平台' as const, folders: [] as [] },
  xhs: { code: 'VO5', line: L_XHS, platforms: '小红书' as const, folders: ['promo_ending' as const] },
  twin: { code: 'VO6', line: L_OPEN, platforms: '全平台' as const, folders: ['speech_opening' as const] },
};
type VoiceKey = keyof typeof VOICE_FIXTURES;

/** 画面素材夹具：编号与文件名。 */
const SHOT_FIXTURES = {
  g1: { code: 'G1', file: '钩子镜头_悬念-抗造_全平台_单人出镜_猫爪划皮面' },
  p1: { code: 'P1', file: '产品展示_整体外观_全平台_无人出镜_沙发全景' },
  p2: { code: 'P2', file: '人物使用-体验_场景-客厅_全平台_单人出镜_全景体验' },
  p3: { code: 'P3', file: '产品卖点展示_细节-扶手_全平台_无人出镜_扶手特写' },
  p4: { code: 'P4', file: '产品卖点展示_细节-坐感_全平台_无人出镜_坐感特写' },
};
type ShotKey = keyof typeof SHOT_FIXTURES;

// ---------------------------------------------------------------------------
// 假文本模型：卖点对照、口播对照、写文案、配镜排序全在一个模型里按 kind 回答
// ---------------------------------------------------------------------------

interface ModelOptions {
  /** 口播对照时认定为对上「卖点过程」的那句台词；不传表示都不匹配。 */
  matchedVoiceLine?: string | null;
  /** 首稿返回空壳模拟这条失败；返回 true 时不写稿。 */
  failDraft?: (payload: Record<string, unknown>) => boolean;
  /** 拿到这句候选原声时也判断接不上本稿，写纯配音并声明 skip（适配判断夹具）。 */
  skipVoiceLine?: string | null;
}

/** 所有假模型共用同一套稿号，避免不同模型写出的标题撞上已有文案（夹具手段）。 */
let globalDraftTag = 0;

function makeModel(options: ModelOptions = {}) {
  const calls: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const counters = { draft: 0, repair: 0, templateAnalysis: 0, pointFilter: 0 };

  function nextTag(): string {
    globalDraftTag += 1;
    return `第${globalDraftTag}版`;
  }

  function draftOf(payload: Record<string, unknown>): Record<string, unknown> {
    const assignment = payload.voiceOverAssignment as { line?: string } | undefined;
    const voiceLines = (payload.voiceOverLines as Array<{ line?: string }> | undefined) ?? [];
    const skipVoice = Boolean(assignment?.line && options.skipVoiceLine
      && assignment.line === options.skipVoiceLine);
    const tag = nextTag();
    // 每条稿用一段独立的长标记，避免整批判重把不同脚本判成雷同（夹具手段，不是被测行为）。
    const token = createHash('sha256').update(`draft-${tag}`).digest('hex').slice(0, 40);
    // 分到口播就逐字写那一句；判断接不上时写纯配音并声明 skip；纯配音写成不含口播的句子。
    // 非口播句不写逗号、每句都带独立长标记，避免整批按句判重把不同脚本判成雷同（夹具手段）。
    const hook = skipVoice
      ? `${token}客厅换沙发先看皮面再看坐感。`
      : assignment?.line ?? voiceLines[0]?.line ?? `${token}客厅换沙发先看皮面再看坐感。`;
    const decision = assignment && !skipVoice ? { voiceOverDecision: 'adopt' } : skipVoice ? { voiceOverDecision: 'skip' } : {};
    const labels = (payload.template as { requiredSegmentLabels?: string[] } | undefined)?.requiredSegmentLabels;
    if (labels?.length) {
      const texts = [
        hook,
        `${token}翻过来能看实木框架框架质保二十年挑沙发这地方可以多看一眼。`,
        `对比框架看完就点下方链接看看${token}。`,
      ];
      return {
        title: `口播脚本${tag}`,
        coverTitleParts: { primary: `封面${tag}`, secondary: '沙发怎么挑' },
        note: '',
        ...decision,
        segments: labels.map((label, index) => ({ label, text: texts[index] ?? `${token}`, refs: index === 1 ? [1] : [] })),
      };
    }
    return {
      title: `口播脚本${tag}`,
      coverTitleParts: { primary: `封面${tag}`, secondary: '沙发怎么挑' },
      note: '',
      ...decision,
      segments: [
        { label: '钩子', text: hook, refs: [] },
        { label: '痛点', text: `${token}怕猫抓也怕不好打理很多人卡在这一步。`, refs: [1] },
        { label: '卖点', text: `${token}这张沙发用半青皮猫爪划一下也不心疼。`, refs: [2] },
        { label: '逼单', text: `喜欢就点下方链接看看${token}。`, refs: [] },
      ],
    };
  }

  const model = {
    id: 'fake-voice-model', name: '假口播模型', model: 'fake-voice/1',
    async complete(input: { userPrompt: string }) {
      const payload = JSON.parse(input.userPrompt) as Record<string, unknown>;
      const rawKind = String(payload.kind ?? payload.task ?? '');
      if (rawKind === 'compare_selling_points_with_materials') {
        return { matches: [{ pointId: 'SP1', materialCodes: ['G1'] }] };
      }
      if (rawKind === 'review_voice_lines_with_selling_points') {
        const lines = (payload.voiceLines as Array<{ line: string }>).map(item => ({
          line: item.line,
          matchedPointId: options.matchedVoiceLine && item.line === options.matchedVoiceLine ? 'SP1' : null,
          requiresDecision: false,
          suggests: '',
        }));
        return { lines };
      }
      const kind = rawKind.replace(/^viral_/, '');
      calls.push({ kind, payload });
      if (kind === 'point_filter') {
        counters.pointFilter += 1;
        return { keep: [1, 2] };
      }
      if (kind === 'template_analysis') {
        counters.templateAnalysis += 1;
        return {
          说话感觉: '像朋友聊天', 开头词: ['你家'], 句长: '短句', 钩子套路: '先问一句', 结尾方式: '给理由',
          禁用词: ['绝了'], 结构走向: ['动作开场', '翻底展示', '逼单'],
        };
      }
      if (kind === 'draft') {
        counters.draft += 1;
        if (options.failDraft?.(payload)) return { segments: [] };
        return draftOf(payload);
      }
      if (kind === 'repair') {
        counters.repair += 1;
        return payload.currentDraft ?? draftOf(payload);
      }
      throw new Error(`测试没有为 ${kind} 准备回答`);
    },
  };
  return { model, calls, counters };
}

/** 配镜排序假模型：口播行给 voiceOverIndex，其他行按素材顺序给候选。 */
function makeRankingModel() {
  const model = {
    id: 'fake-ranking', name: '假配镜模型', model: 'fake-ranking/1',
    async complete(input: { userPrompt: string }) {
      const payload = JSON.parse(input.userPrompt) as {
        lines: Array<{ lineIndex: number; text: string }>;
        materials: Array<{ code: string }>;
        voiceLines: Array<{ text: string }>;
      };
      const codes = payload.materials.map(item => item.code);
      return {
        lines: payload.lines.map(line => {
          const voiceIndex = payload.voiceLines.findIndex(item => item.text === line.text);
          if (voiceIndex >= 0) return { lineIndex: line.lineIndex, candidates: [], voiceOverIndex: voiceIndex };
          return {
            lineIndex: line.lineIndex, voiceOverIndex: null,
            candidates: codes.slice(0, Math.min(2, codes.length)).map((code, index) => ({ code, score: 10 - index })),
          };
        }),
      };
    },
  };
  return { model };
}

/** 补写要写完文案再配镜：同一个假模型按提示词类型分别回答。 */
function makeWriteAndRankModel(options: ModelOptions = {}) {
  const writer = makeModel(options);
  const ranker = makeRankingModel();
  const model = {
    id: 'fake-voice-model', name: '假口播模型', model: 'fake-voice/1',
    async complete(input: { userPrompt: string }) {
      const payload = JSON.parse(input.userPrompt) as { kind?: string };
      if (String(payload.kind ?? '') === 'viral_ranking') return ranker.model.complete(input);
      return writer.model.complete(input);
    },
  };
  return { model, writer, ranker };
}

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','口播预分配');");
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { organizeFormulaMaterialNotes, readFormulaMaterialNotes } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const { saveFormulaMaterialFolders } = await import('../lib/live-mixcut/formula/material-folder-store.ts');
  const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
  const { saveFormulaSourceSpeechCache } = await import('../lib/live-mixcut/formula/speech-cache.ts');
  const { captureFormulaSpeechService } = await import('../lib/live-mixcut/formula/speech-provider.ts');
  const { VIDEO_ACTION_ANALYSIS_METHOD: method } = await import('../lib/media-core/adapters/video-analysis.ts');
  const { importViralTemplateLibrary } = await import('../lib/live-mixcut/viral/templates.ts');
  const { compareSellingPointsWithMaterials, reviewVoiceLinesAgainstSellingPoints, collectViralVoiceLines } =
    await import('../lib/live-mixcut/viral/comparisons.ts');
  const { readViralMaterialCatalog } = await import('../lib/live-mixcut/viral/material-catalog.ts');
  const {
    startViralWriteRun, cancelViralWriteRun, continueViralWriteRun, retryViralCopy, deleteViralDraft, editViralDraft,
    readViralWriteProgress, readViralWriteOverview,
  } = await import('../lib/live-mixcut/viral/copy-run.ts');
  const { scheduleViralReview } = await import('../lib/live-mixcut/viral/schedule.ts');
  const { confirmViralScripts } = await import('../lib/live-mixcut/viral/confirm.ts');
  const { readViralReviewView } = await import('../lib/live-mixcut/viral/review.ts');
  const { supplementViralCopies, deleteViralCopy } = await import('../lib/live-mixcut/viral/review-edit.ts');

  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);

  // 素材视频一次生成，多个批次复用同一份文件；每个批次各自登记绑定。
  const assetIds = new Map<string, string>();
  let colorSeed = 0x203040;
  async function videoAsset(key: string): Promise<string> {
    const existing = assetIds.get(key);
    if (existing) return existing;
    const file = path.join(root, `asset-${assetIds.size}.mp4`);
    colorSeed = (colorSeed + 0x1d47) & 0xffffff;
    await runFfmpeg(['-f', 'lavfi', '-i', `color=0x${colorSeed.toString(16).padStart(6, '0')}:s=64x64:r=24:d=1`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
    const assetId = await registerManagedCopy(db, 'p', { sourcePath: file });
    assetIds.set(key, assetId);
    return assetId;
  }
  const speechService = captureFormulaSpeechService();
  assert.equal(speechService.configured, true);
  function speechWords(line: string) {
    const parts = line.replace(/[。！？]$/, '').split(/[，,、]/);
    let start = 1_200_000;
    return parts.map(part => {
      const word = { text: part, startUs: start, endUs: start + 600_000 };
      start += 700_000;
      return word;
    });
  }
  let fingerprintSeed = 0;
  /** 口播素材的原声缓存：计划台词写在文件名里，实际原声与计划台词只差标点。 */
  async function voiceAsset(key: VoiceKey): Promise<string> {
    const assetId = await videoAsset(`voice-${key}`);
    const fixture = VOICE_FIXTURES[key];
    const binding = registerFormulaAssetBinding(db, 'p', placeholderBatch, {
      assetId, sourcePath: `素材/${fixture.code}_通用口播话术_口播-真人_${fixture.platforms}_单人出镜_“${fixture.line}”.mp4`,
    });
    fingerprintSeed += 1;
    saveFormulaSourceSpeechCache(db, 'p', { contentFingerprint: binding.contentFingerprint,
      serviceIdentityJson: JSON.stringify(speechService.identity),
      result: { algorithmVersion: 'formula-source-speech/1', executionReady: false, assetId,
        contentFingerprint: binding.contentFingerprint, status: 'transcribed', sourceId: `fixture-${key}-${fingerprintSeed}`,
        mediaDurationUs: 5_000_000, reviewStatus: 'pending', text: `三二一开始。${fixture.line}OK.`,
        words: [{ text: '三二一开始', startUs: 0, endUs: 1_000_000 }, ...speechWords(fixture.line),
          { text: 'OK', startUs: 4_200_000, endUs: 4_400_000 }],
        audioStreamIndex: 0, transcriptionIdentity: null } });
    return assetId;
  }

  const vision = { id: 'fake-vision', name: '假画面', model: 'fake/1', analyze: async () => ({
    method, durationUs: 3_000_000, summary: '猫爪划过皮面', sellingPoints: [],
    semanticTags: [], qualityIssues: [], coverFrameTimesUs: [],
    usableRanges: [{ startUs: 600_000, endUs: 2_500_000, qualityScore: 0.9 }],
    scenes: [{ startUs: 0, endUs: 3_000_000, description: '猫爪划过皮面', labels: [], qualityScore: 0.9 }],
    folders: [],
  }) };

  // 先登记一次口播绑定只为拿 contentFingerprint 写原声缓存；真实批次再各自登记。
  const placeholderBatch = createBatchProduction(db, 'p', '占位', undefined, { planningMode: 'formula' });
  const voiceAssets = new Map<VoiceKey, string>();
  for (const key of Object.keys(VOICE_FIXTURES) as VoiceKey[]) voiceAssets.set(key, await voiceAsset(key));
  const shotAssets = new Map<ShotKey, string>();
  for (const key of Object.keys(SHOT_FIXTURES) as ShotKey[]) shotAssets.set(key, await videoAsset(`shot-${key}`));

  /** 给一个批次准备素材、画面分析、原声与素材文件夹。 */
  async function seedBatch(batchId: string, spec: { shots: ShotKey[]; voices: VoiceKey[] }) {
    const bindings: string[] = [];
    for (const key of spec.shots) {
      const fixture = SHOT_FIXTURES[key];
      bindings.push(registerFormulaAssetBinding(db, 'p', batchId, {
        assetId: shotAssets.get(key)!, sourcePath: `素材/${fixture.code}_${fixture.file}.mp4`,
      }).id);
    }
    for (const key of spec.voices) {
      const fixture = VOICE_FIXTURES[key];
      bindings.push(registerFormulaAssetBinding(db, 'p', batchId, {
        assetId: voiceAssets.get(key)!,
        sourcePath: `素材/${fixture.code}_通用口播话术_口播-真人_${fixture.platforms}_单人出镜_“${fixture.line}”.mp4`,
      }).id);
    }
    await organizeFormulaMaterialNotes(db, 'p', batchId,
      { expectedRevision: readFormulaMaterialNotes(db, 'p', batchId).revision, bindingIds: bindings }, vision);
    const view = readFormulaMaterialView(db, 'p', batchId);
    for (const key of spec.voices) {
      const fixture = VOICE_FIXTURES[key];
      const item = view.items.find(entry => entry.assetId === voiceAssets.get(key))!;
      saveFormulaMaterialFolders(db, 'p', batchId, {
        assetId: voiceAssets.get(key)!, folders: [...fixture.folders], expectedRevision: item.foldersRevision,
      });
    }
  }

  // 卖点库与模板库：全局一份。
  const now = new Date().toISOString();
  const libraryId = 'lib-1';
  db.prepare(`INSERT INTO live_mixcut_viral_selling_point_libraries
    (id,projectId,revision,sourceFingerprint,modelJson,status,reportJson,createdAt)
    VALUES (?,'p',1,'fp','{}','ready',?,?)`).run(libraryId,
    JSON.stringify({ pages: [{ pageIndex: 0, filename: 'detail.png', width: 1200, height: 4000, tileCount: 1,
      productName: '云朵沙发', category: '沙发', subCategory: '真皮沙发', brand: '' }] }), now);
  const insertPoint = db.prepare(`INSERT INTO live_mixcut_viral_selling_points
    (id,libraryId,ordinal,title,factText,detail,evidence,limitsJson,checked,createdAt)
    VALUES (?,?,?,?,?,?,?,?,1,?)`);
  insertPoint.run('sp1', libraryId, 0, '半青皮', '采用半青皮，皮面厚 1.2 毫米', '半青皮耐刮', '详情页原文一', '[]', now);
  insertPoint.run('sp2', libraryId, 1, '高靠背', '靠背高 97 厘米', '靠背 97 厘米', '详情页原文二', '[]', now);

  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('模板');
  sheet.addRow(['脚本编号', '类目', '子类目', '模板名称', '标题', '参考文案', '结构拆解', '结构摘要', '模板ID']);
  sheet.addRow(['J1', '沙发', '真皮沙发', '云朵真皮沙发', '客厅不大也能放的真皮沙发', REF_TEXT, '钩子>痛点>卖点>逼单', '先问一句再说顾虑', 'tpl-1']);
  sheet.addRow(['J2', '沙发', '真皮沙发', '意式极简沙发', '小客厅也能摆的意式沙发',
    '先聊客厅大小，再说皮面怎么挑，最后给一个下单理由。', '钩子>卖点>逼单', '先聊场景再讲材质', 'tpl-2']);
  sheet.addRow(['J3', '沙发', '真皮沙发', '奶油风沙发', '奶油风也能撑住客厅',
    '先说奶油风怎么不显脏，再讲皮面，最后给理由。', '钩子>卖点>逼单', '先聊风格再讲材质', 'tpl-3']);
  sheet.addRow(['J4', '沙发', '真皮沙发', '实木框架沙发', '框架看得见的沙发',
    '先看框架，再说皮面，最后给一个理由。', '钩子>卖点>逼单', '先说结构再讲材质', 'tpl-4']);
  sheet.addRow(['J5', '沙发', '真皮沙发', '坐感沙发', '坐下去就不想起来',
    '先坐一下，再说支撑，最后给一个理由。', '钩子>卖点>逼单', '先说坐感再讲支撑', 'tpl-5']);
  sheet.addRow(['J6', '沙发', '真皮沙发', '耐脏沙发', '猫抓也不怕的沙发',
    '先说猫抓，再说打理，最后给一个理由。', '钩子>卖点>逼单', '先说耐脏再讲打理', 'tpl-6']);
  sheet.addRow(['DJ381', '沙发', '真皮沙发', '抖音沙发模板', '抖音沙发模板',
    '正文：先看沙发侧面，再坐下感受靠背。', '', '', 'xm1a-dj381']);
  sheet.addRow(['DJ382', '沙发', '真皮沙发', '抖音模板二', '抖音模板二',
    '正文：把沙发翻过来看框架。', '', '', 'xm1a-dj382']);
  sheet.addRow(['DJ383', '沙发', '真皮沙发', '抖音模板三', '抖音模板三',
    '正文：靠近看皮面纹理。', '', '', 'xm1a-dj383']);
  await importViralTemplateLibrary(db, { bytes: Buffer.from(await book.xlsx.writeBuffer()), filename: '模板.xlsx' });

  /** 最近一次运行里某条脚本落库的 notesJson。 */
  function notesOf(batchId: string, copyIndex: number, ordinal = 0): Record<string, unknown> {
    const run = readViralWriteOverview(db, 'p', batchId).run;
    assert(run, '应当有写脚本运行');
    const row = db.prepare(`SELECT notesJson FROM live_mixcut_viral_scripts
      WHERE runId=? AND copyIndex=? AND ordinal=? AND deleted=0`).get(run.id, copyIndex, ordinal) as
      { notesJson: string } | undefined;
    assert(row, `第 ${copyIndex} 条脚本应当存在`);
    return JSON.parse(row.notesJson) as Record<string, unknown>;
  }

  // -------------------------------------------------------------------------
  // A. 同平台 2 个名额、批量写 3 条：前两条各拿不同编号，第三条纯配音，全部成功
  // -------------------------------------------------------------------------
  const batchA = createBatchProduction(db, 'p', '同平台超额', undefined, { planningMode: 'formula' });
  await seedBatch(batchA, { shots: ['g1', 'p1'], voices: ['open', 'end'] });
  const modelA = makeModel();
  const runA = await startViralWriteRun(db, 'p', batchA,
    { platformCounts: { 淘宝信息流: 3 }, durations: { 淘宝信息流: 15 }, copies: 1, providerId: 'fake-voice-model' },
    modelA.model);
  assert.equal(runA.run?.state, 'completed');
  assert.deepEqual(runA.run?.counts, { total: 3, ready: 3, failed: 0, queued: 0, writing: 0 });
  assert.deepEqual(runA.run?.errors, []);
  assert.deepEqual(runA.run?.plan.map(item => item.voiceOver?.code ?? null), ['VO1', 'VO3', null],
    '写作计划把两个名额预分配给前两条，第三条显式 nameless');
  assert.deepEqual(runA.run?.plan.slice(0, 2).map(item => item.voiceOver?.line), [L_OPEN, L_END]);
  assert.equal(runA.run?.plan[2]?.voiceOver, null, '名额用完的计划项显式记为 null');
  assert(runA.scripts[0]!.bodyText.includes(L_OPEN), '第 1 条逐字写进预分配口播');
  assert(runA.scripts[1]!.bodyText.includes(L_END), '第 2 条逐字写进预分配口播');
  assert(![L_OPEN, L_END].some(line => runA.scripts[2]!.bodyText.includes(line)), '第 3 条不写任何本平台口播');
  assert.equal(notesOf(batchA, 1).voiceOver && (notesOf(batchA, 1).voiceOver as { code: string }).code, 'VO1');
  assert.equal(notesOf(batchA, 2).voiceOver && (notesOf(batchA, 2).voiceOver as { code: string }).code, 'VO3');
  assert.equal(notesOf(batchA, 3).voiceOver, null, '纯配音行把占用显式写成 null');
  const draftPrompts = modelA.calls.filter(call => call.kind === 'draft').map(call => call.payload);
  const assignmentCodes = draftPrompts
    .map(prompt => (prompt.voiceOverAssignment as { logicalCode?: string } | undefined)?.logicalCode ?? null)
    .sort();
  assert.deepEqual(assignmentCodes, ['VO1', 'VO3', null].sort());
  const purePrompt = draftPrompts.find(prompt => !Object.prototype.hasOwnProperty.call(prompt, 'voiceOverAssignment'))!;
  assert((purePrompt.hardRules as string[]).some(rule => rule.includes('没有分到口播镜头')),
    '没有名额的提示词切到纯配音模式');

  // -------------------------------------------------------------------------
  // B. 同批多平台 + 全平台口播：各平台独立消费，各用 1 次
  // -------------------------------------------------------------------------
  const batchB = createBatchProduction(db, 'p', '多平台全平台口播', undefined, { planningMode: 'formula' });
  await seedBatch(batchB, { shots: ['g1', 'p1'], voices: ['open'] });
  const modelB = makeModel();
  const runB = await startViralWriteRun(db, 'p', batchB,
    { platformCounts: { 淘宝信息流: 1, 小红书: 1 }, copies: 1, providerId: 'fake-voice-model' },
    modelB.model);
  assert.equal(runB.run?.state, 'completed');
  assert.deepEqual(runB.run?.plan.map(item => [item.platform, item.voiceOver?.code ?? null]),
    [['淘宝信息流', 'VO1'], ['小红书', 'VO1']], '全平台口播在抖音、小红书各可分配 1 次');
  assert.deepEqual(runB.scripts.map(script => script.platform), ['淘宝信息流', '小红书']);
  for (const script of runB.scripts) assert(script.bodyText.includes(L_OPEN), '两个平台都按预分配写同一句全平台口播');
  const notesB1 = notesOf(batchB, 1).voiceOver as { code: string };
  const notesB2 = notesOf(batchB, 2).voiceOver as { code: string };
  assert.equal(notesB1.code, 'VO1');
  assert.equal(notesB2.code, 'VO1');
  assert.deepEqual(runB.run?.frozen?.voLinesByPlatform?.['淘宝信息流'], [L_OPEN], '冻结快照保留平台口播清单');
  assert.deepEqual(runB.run?.frozen?.voLinesByPlatform?.['小红书'], [L_OPEN]);

  // -------------------------------------------------------------------------
  // C. 抖音专用模板：中段卖点口播只配给主卖点对照一致的那条，其余按开头/结尾优先
  // -------------------------------------------------------------------------
  const batchC = createBatchProduction(db, 'p', '抖音中段匹配', undefined, { planningMode: 'formula' });
  await seedBatch(batchC, { shots: ['g1'], voices: ['open', 'mid', 'end'] });
  const optionsC: ModelOptions = {};
  const modelC = makeModel(optionsC);
  const voiceReviewLines = collectViralVoiceLines(readViralMaterialCatalog(db, 'p', batchC).items);
  optionsC.matchedVoiceLine = voiceReviewLines.map(item => item.line).find(line => line.includes('卖点的过程'))!;
  assert.ok(optionsC.matchedVoiceLine, '中段口播的实际原声能从素材里读到');
  await compareSellingPointsWithMaterials(db, 'p', batchC, { libraryId, model: modelC.model });
  await reviewVoiceLinesAgainstSellingPoints(db, 'p', batchC, { libraryId, model: modelC.model });
  const runC = await startViralWriteRun(db, 'p', batchC,
    { platformCounts: { 抖音: 3 }, copies: 1, providerId: 'fake-voice-model' }, modelC.model);
  assert.equal(runC.run?.state, 'completed', JSON.stringify(runC.run?.errors));
  assert.deepEqual(runC.run?.plan.map(item => item.voiceOver?.code ?? null), ['VO2', 'VO1', 'VO3'],
    '先消费与主卖点匹配的中段口播，再依次消费开头、结尾口播');
  assert(runC.scripts[0]!.bodyText.includes(optionsC.matchedVoiceLine), '匹配的中段口播写进第 1 条');
  assert(runC.scripts[1]!.bodyText.includes(L_OPEN), '开头类口播配给第 2 条');
  assert(runC.scripts[2]!.bodyText.includes(L_END), '结尾类口播配给第 3 条');
  const midPrompt = modelC.calls.filter(call => call.kind === 'draft').map(call => call.payload)
    .find(prompt => (prompt.voiceOverAssignment as { logicalCode?: string } | undefined)?.logicalCode === 'VO2')!;
  assert.equal((midPrompt.voiceOverAssignment as { placementLabel: string }).placementLabel, '适合中段',
    '中段口播的素材文件夹和位置提示透传给模型');

  // -------------------------------------------------------------------------
  // D. 抖音专用模板：没有对上主卖点的中段口播不强塞；未分类口播可直接分配
  // -------------------------------------------------------------------------
  const batchD = createBatchProduction(db, 'p', '抖音不强塞中段', undefined, { planningMode: 'formula' });
  await seedBatch(batchD, { shots: ['g1'], voices: ['mid', 'any'] });
  const modelD = makeModel();
  const runD = await startViralWriteRun(db, 'p', batchD,
    { platformCounts: { 抖音: 2 }, copies: 1, providerId: 'fake-voice-model' }, modelD.model);
  assert.equal(runD.run?.state, 'completed', JSON.stringify(runD.run?.errors));
  assert.deepEqual(runD.run?.plan.map(item => item.voiceOver?.code ?? null), ['VO4', null],
    '未分类口播可以直接分配；没对上主卖点的中段口播不强塞，宁可不配');
  assert(runD.scripts[0]!.bodyText.includes(L_ANY));
  assert(![L_MID, L_ANY].some(line => runD.scripts[1]!.bodyText.includes(line)));
  assert.equal((notesOf(batchD, 1).voiceOver as { code: string }).code, 'VO4');
  assert.equal(notesOf(batchD, 2).voiceOver, null);

  // -------------------------------------------------------------------------
  // E. 追加模式：先扣未删除旧稿占用；删掉旧稿后名额重新释放
  // -------------------------------------------------------------------------
  const batchE = createBatchProduction(db, 'p', '追加扣减与删稿释放', undefined, { planningMode: 'formula' });
  await seedBatch(batchE, { shots: ['g1', 'p1'], voices: ['open', 'end'] });
  const runE1 = await startViralWriteRun(db, 'p', batchE,
    { platformCounts: { 淘宝信息流: 2 }, copies: 1, providerId: 'fake-voice-model', mode: 'replace' },
    makeModel().model);
  assert.deepEqual(runE1.run?.plan.map(item => item.voiceOver?.code ?? null), ['VO1', 'VO3']);
  const runE2 = await startViralWriteRun(db, 'p', batchE,
    { platformCounts: { 淘宝信息流: 2 }, copies: 1, providerId: 'fake-voice-model' }, makeModel().model);
  assert.equal(runE2.scripts.length, 4, '追加模式保留旧稿并新增两条');
  assert.deepEqual(runE2.run?.plan.map(item => item.voiceOver?.code ?? null), [null, null],
    '两个名额都被未删除旧稿占着，追加的两条显式纯配音');
  assert.equal((notesOf(batchE, 1).voiceOver as { code: string }).code, 'VO1', '继承的旧稿占用原样保留');
  assert.equal((notesOf(batchE, 2).voiceOver as { code: string }).code, 'VO3');
  assert.equal(notesOf(batchE, 3).voiceOver, null);
  assert.equal(notesOf(batchE, 4).voiceOver, null);
  const occupier = runE2.scripts.find(script => script.copyIndex === 1)!;
  const afterDelete = deleteViralDraft(db, 'p', batchE, { runId: runE2.run!.id, scriptId: occupier.id });
  assert.equal(afterDelete.scripts.length, 3);
  const runE3 = await startViralWriteRun(db, 'p', batchE,
    { platformCounts: { 淘宝信息流: 1 }, copies: 1, providerId: 'fake-voice-model' }, makeModel().model);
  assert.deepEqual(runE3.run?.plan.map(item => item.voiceOver?.code ?? null), ['VO1'],
    '删掉占用 VO1 的旧稿后，该名额重新参与分配');
  const newScript = runE3.scripts.find(script => script.copyIndex === 4)!;
  assert(newScript.bodyText.includes(L_OPEN));
  assert.equal((notesOf(batchE, 4).voiceOver as { code: string }).code, 'VO1');

  const editBatch = createBatchProduction(db, 'p', '改稿后追加', undefined, { planningMode: 'formula' });
  await seedBatch(editBatch, { shots: ['p1'], voices: ['open', 'end', 'any'] });
  const beforeEdit = await startViralWriteRun(db, 'p', editBatch,
    { platformCounts: { 淘宝信息流: 1 }, copies: 2, providerId: 'fake-voice-model' }, makeModel().model);
  const edited = beforeEdit.scripts[0]!;
  const saved = editViralDraft(db, 'p', editBatch, {
    runId: beforeEdit.run!.id, scriptId: edited.id, expectedUpdatedAt: edited.updatedAt,
    text: edited.bodyText.replace(L_OPEN, L_END),
  });
  assert(saved.scripts.every(row => row.bodyText.includes(L_END)));
  const appended = await startViralWriteRun(db, 'p', editBatch,
    { platformCounts: { 淘宝信息流: 2 }, copies: 1, providerId: 'fake-voice-model' }, makeModel().model);
  assert.deepEqual(appended.run!.plan.map(item => item.voiceOver?.code), ['VO1', 'VO4'],
    '所有份次改稿后，追加可取回 VO1，手改正文的 VO3 已占用');

  const legacyBatch = createBatchProduction(db, 'p', '旧稿多份次同词不同编号', undefined, { planningMode: 'formula' });
  await seedBatch(legacyBatch, { shots: ['g1', 'p1'], voices: ['open', 'twin'] });
  const legacyRun = await startViralWriteRun(db, 'p', legacyBatch,
    { platformCounts: { 淘宝信息流: 1 }, copies: 2, providerId: 'fake-voice-model' }, makeModel().model);
  db.prepare(`UPDATE live_mixcut_viral_scripts SET notesJson=json_remove(notesJson,'$.voiceOver') WHERE runId=?`)
    .run(legacyRun.run!.id);
  const legacyAppend = await startViralWriteRun(db, 'p', legacyBatch,
    { platformCounts: { 淘宝信息流: 1 }, copies: 1, providerId: 'fake-voice-model' }, makeModel().model);
  assert.equal(legacyAppend.run!.plan[0]?.voiceOver?.code, 'VO6', '同篇旧稿的两份只扣一个同词编号');
  assert.equal((notesOf(legacyBatch, 2).voiceOver as { code: string }).code, 'VO6');

  // -------------------------------------------------------------------------
  // F. 并发写作：同平台两条脚本不会拿到同一个素材编号
  // -------------------------------------------------------------------------
  const batchF = createBatchProduction(db, 'p', '并发不争抢', undefined, { planningMode: 'formula' });
  await seedBatch(batchF, { shots: ['g1', 'p1'], voices: ['open', 'mid', 'end', 'any'] });
  const runF = await startViralWriteRun(db, 'p', batchF,
    { platformCounts: { 淘宝信息流: 4 }, copies: 1, providerId: 'fake-voice-model' },
    makeModel({ failDraft: () => false }).model);
  assert.equal(runF.run?.state, 'completed');
  assert.deepEqual(runF.run?.plan.map(item => item.voiceOver?.code ?? null), ['VO1', 'VO2', 'VO3', 'VO4']);
  const storedCodes = runF.scripts.map(script => {
    const notes = notesOf(batchF, script.copyIndex).voiceOver as { code: string } | null;
    return notes?.code ?? null;
  });
  assert.equal(new Set(storedCodes).size, 4, '四条脚本落库的占用编号两两不同');
  assert(storedCodes.every(code => code !== null));

  // -------------------------------------------------------------------------
  // G1. 单条失败后重试：沿用原预分配（原本纯配音的重试后仍是纯配音）
  // -------------------------------------------------------------------------
  const batchG1 = createBatchProduction(db, 'p', '失败重试沿用', undefined, { planningMode: 'formula' });
  await seedBatch(batchG1, { shots: ['g1', 'p1'], voices: ['open'] });
  let pureAttempts = 0;
  const failingG1 = makeModel({
    failDraft: payload => {
      if (Object.prototype.hasOwnProperty.call(payload, 'voiceOverAssignment')) return false;
      pureAttempts += 1;
      return pureAttempts <= 2;
    },
  });
  const runG1 = await startViralWriteRun(db, 'p', batchG1,
    { platformCounts: { 淘宝信息流: 2 }, copies: 1, providerId: 'fake-voice-model', mode: 'replace' },
    failingG1.model);
  assert.deepEqual(runG1.run?.counts, { total: 2, ready: 1, failed: 1, queued: 0, writing: 0 });
  assert.deepEqual(runG1.run?.plan.map(item => item.voiceOver?.code ?? null), ['VO1', null]);
  const retried = await retryViralCopy(db, 'p', batchG1, { runId: runG1.run!.id, copyIndex: 2 }, makeModel().model);
  assert.equal(retried.run?.state, 'completed');
  assert.deepEqual(retried.run?.plan.map(item => item.voiceOver?.code ?? null), ['VO1', null],
    '重试不重算计划，原预分配保持不变');
  assert.equal((notesOf(batchG1, 1).voiceOver as { code: string }).code, 'VO1');
  assert.equal(notesOf(batchG1, 2).voiceOver, null, '原本纯配音的重试后仍是纯配音');

  // -------------------------------------------------------------------------
  // G2. 停止后继续：排队中的脚本仍按计划项预分配写
  // -------------------------------------------------------------------------
  const batchG2 = createBatchProduction(db, 'p', '继续沿用', undefined, { planningMode: 'formula' });
  await seedBatch(batchG2, { shots: ['g1', 'p1'], voices: ['open'] });
  const slowModel = makeModel();
  const slow = { ...slowModel.model, async complete(input: { userPrompt: string }) {
    await new Promise(resolve => setTimeout(resolve, 250));
    return slowModel.model.complete(input);
  } };
  const startPromise = startViralWriteRun(db, 'p', batchG2,
    { platformCounts: { 淘宝信息流: 3 }, copies: 1, providerId: 'fake-voice-model', mode: 'replace' }, slow);
  let running = readViralWriteProgress(db, 'p', batchG2);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    running = readViralWriteProgress(db, 'p', batchG2);
    if (running?.state === 'running' && running.counts.writing > 0) break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(running?.state, 'running');
  cancelViralWriteRun(db, 'p', batchG2, { runId: running!.id });
  const stopped = await startPromise;
  assert.equal(stopped.run?.state, 'cancelled');
  const plannedCodes = new Map(stopped.run!.plan.map(item => [item.copyIndex, item.voiceOver?.code ?? null]));
  const resumed = await continueViralWriteRun(db, 'p', batchG2, { runId: stopped.run!.id }, makeModel().model);
  assert.equal(resumed.run?.state, 'completed');
  assert.equal(resumed.run?.counts.queued, 0);
  for (const script of resumed.scripts) {
    const expected = plannedCodes.get(script.copyIndex) ?? null;
    const actual = (notesOf(batchG2, script.copyIndex).voiceOver as { code: string } | null)?.code ?? null;
    assert.equal(actual, expected, `继续写第 ${script.copyIndex} 条仍按原预分配 ${expected ?? '纯配音'}`);
  }
  assert(resumed.run?.plan.some(item => item.voiceOver === null), '这条运行里有明确纯配音的计划项');

  // -------------------------------------------------------------------------
  // G3. 旧运行（计划项没有 voiceOver 字段）继续：回退冻结口播清单，不报错
  // -------------------------------------------------------------------------
  const batchG3 = createBatchProduction(db, 'p', '旧运行兼容', undefined, { planningMode: 'formula' });
  await seedBatch(batchG3, { shots: ['g1', 'p1'], voices: ['open'] });
  const runG3 = await startViralWriteRun(db, 'p', batchG3,
    { platformCounts: { 淘宝信息流: 2 }, copies: 1, providerId: 'fake-voice-model', mode: 'replace' }, makeModel().model);
  const oldRunId = runG3.run!.id;
  const storedPlan = JSON.parse((db.prepare('SELECT templatePlanJson FROM live_mixcut_viral_write_runs WHERE id=?')
    .get(oldRunId) as { templatePlanJson: string }).templatePlanJson) as Array<Record<string, unknown>>;
  db.prepare(`UPDATE live_mixcut_viral_write_runs SET templatePlanJson=?,state='cancelled',phase='done' WHERE id=?`).run(
    JSON.stringify(storedPlan.map(item => Object.fromEntries(
      Object.entries(item).filter(([key]) => key !== 'voiceOver')))), oldRunId);
  db.prepare(`UPDATE live_mixcut_viral_scripts SET status='queued',errorMessage=NULL WHERE runId=? AND deleted=0`).run(oldRunId);
  const compatModel = makeModel();
  const compatResumed = await continueViralWriteRun(db, 'p', batchG3, { runId: oldRunId }, compatModel.model);
  assert.equal(compatResumed.run?.state, 'completed', '旧运行继续不报错');
  assert.deepEqual(compatResumed.run?.plan.map(item => Object.prototype.hasOwnProperty.call(item, 'voiceOver')),
    [false, false], '旧运行的计划项不会被补写预分配字段');
  const compatDrafts = compatModel.calls.filter(call => call.kind === 'draft').map(call => call.payload);
  assert.equal(compatDrafts.length, 2);
  assert(compatDrafts.every(prompt => !Object.prototype.hasOwnProperty.call(prompt, 'voiceOverAssignment')),
    '旧运行按兼容路径调用，不传预分配字段');
  assert(compatDrafts.every(prompt => (prompt.voiceOverLines as unknown[]).length > 0),
    '回退沿用冻结的平台口播台词清单');
  assert(compatDrafts.every(prompt => (prompt.hardRules as string[]).some(rule => rule.includes('候选原声'))),
    '兼容模式把口播当候选原声，不再是必填台词');
  assert(compatDrafts.every(prompt => !(prompt.hardRules as string[]).join('\n').includes('必填口播台词')),
    '旧口径的「必填口播」硬要求已经撤掉');

  // -------------------------------------------------------------------------
  // I. 适配判断放弃名额：模型判断接不上就记 null，后续追加写稿还能再用这一段
  // -------------------------------------------------------------------------
  const batchI = createBatchProduction(db, 'p', '放弃名额后释放', undefined, { planningMode: 'formula' });
  await seedBatch(batchI, { shots: ['g1', 'p1'], voices: ['open'] });
  const skipModel = makeModel({ skipVoiceLine: L_OPEN });
  const skipped = await startViralWriteRun(db, 'p', batchI,
    { platformCounts: { 淘宝信息流: 2 }, copies: 1, providerId: 'fake-voice-model', mode: 'replace' },
    skipModel.model);
  assert.equal(skipped.run?.state, 'completed', JSON.stringify(skipped.run?.errors));
  assert.deepEqual(skipped.run?.plan.map(item => item.voiceOver?.code ?? null), ['VO1', null]);
  assert.equal(notesOf(batchI, 1).voiceOver, null, '判断接不上就记 null，不占这个名额');
  assert(!skipped.scripts[0]!.bodyText.includes(L_OPEN), '放弃后写的是纯配音稿');
  assert(skipped.scripts[0]!.warnings.some(warning => warning.code === 'vo_not_used'),
    '写稿结果标黄说明没有采用这段原声');
  const pendingView = readViralReviewView(db, 'p', batchI);
  assert(pendingView.warnings.some(warning => warning.code === 'vo_not_used' && warning.copyIndex === 1),
    '审脚本表能看到没采用原声的说明');
  // 追加一轮：第一条的 null 不算占用，VO1 重新参与分配。
  const reused = await startViralWriteRun(db, 'p', batchI,
    { platformCounts: { 淘宝信息流: 1 }, copies: 1, providerId: 'fake-voice-model' }, makeModel().model);
  assert.equal(reused.run?.state, 'completed', JSON.stringify(reused.run?.errors));
  assert.equal(reused.run?.plan[0]?.voiceOver?.code, 'VO1', '放弃过的名额在后续脚本里还能再用');
  const reusedScript = reused.scripts.find(script => script.copyIndex === 3)!;
  assert(reusedScript.bodyText.includes(L_OPEN), '后续脚本重新采用这段原声');
  assert.equal((notesOf(batchI, 3).voiceOver as { code: string }).code, 'VO1');

  // -------------------------------------------------------------------------
  // H. 审脚本表补写：扣减当前运行未删除脚本占用，用完转纯配音，删稿后释放
  // -------------------------------------------------------------------------
  const batchH = createBatchProduction(db, 'p', '补写扣减', undefined, { planningMode: 'formula' });
  await seedBatch(batchH, { shots: ['g1', 'p1', 'p2', 'p3', 'p4'], voices: ['open', 'end'] });
  const runH = await startViralWriteRun(db, 'p', batchH,
    { platformCounts: { 淘宝信息流: 1 }, copies: 1, providerId: 'fake-voice-model', mode: 'replace' },
    makeModel().model);
  assert.deepEqual(runH.run?.plan.map(item => item.voiceOver?.code ?? null), ['VO1']);
  await scheduleViralReview(db, 'p', batchH, { model: makeRankingModel().model });
  assert.equal(readViralReviewView(db, 'p', batchH).state, 'scheduled');
  // 冻结后才加入的 VO2 比 VO3 排序靠前，但本次补写仍只使用运行快照。
  await seedBatch(batchH, { shots: [], voices: ['mid'] });
  assert(readViralMaterialCatalog(db, 'p', batchH).items.some(item => item.logicalCode === 'VO2'));

  const supplementModel1 = makeWriteAndRankModel();
  const race = await Promise.allSettled([supplementModel1, makeWriteAndRankModel()].map(({ model }) =>
    supplementViralCopies(db, 'p', batchH, { platform: '淘宝信息流', count: 1, model })));
  assert.equal(race.filter(result => result.status === 'fulfilled' && result.value.written === 1).length, 1);
  assert(race.some(result => result.status === 'rejected' && result.reason.code === 'conflict'),
    '并发补写遇到过期占用时返回冲突，不提交重复的模板或名额');
  assert.equal(readViralReviewView(db, 'p', batchH).readyCopyCount, 2);
  assert.equal((notesOf(batchH, 2).voiceOver as { code: string }).code, 'VO3', '补写先扣掉旧稿占用的 VO1，只分剩下的 VO3');
  const supDrafts1 = supplementModel1.writer.calls.filter(call => call.kind === 'draft').map(call => call.payload);
  assert.deepEqual(supDrafts1.map(prompt => (prompt.voiceOverAssignment as { logicalCode?: string } | undefined)?.logicalCode),
    ['VO3']);

  const supplementModel2 = makeWriteAndRankModel();
  const sup2 = await supplementViralCopies(db, 'p', batchH, {
    platform: '淘宝信息流', count: 1, model: supplementModel2.model,
  });
  assert.equal(sup2.written, 1);
  assert.equal(notesOf(batchH, 3).voiceOver, null, '名额用完后补写脚本正常走纯配音');
  const supDrafts2 = supplementModel2.writer.calls.filter(call => call.kind === 'draft').map(call => call.payload);
  assert.equal(supDrafts2.length, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(supDrafts2[0]!, 'voiceOverAssignment'), false);
  assert((supDrafts2[0]!.hardRules as string[]).some(rule => rule.includes('没有分到口播镜头')));

  deleteViralCopy(db, 'p', batchH, { copyIndex: 1 });
  assert.equal(readViralReviewView(db, 'p', batchH).state, 'scheduled');
  const supplementModel3 = makeWriteAndRankModel();
  const sup3 = await supplementViralCopies(db, 'p', batchH, {
    platform: '淘宝信息流', count: 1, model: supplementModel3.model,
  });
  assert.equal(sup3.written, 1);
  assert.equal((notesOf(batchH, 4).voiceOver as { code: string }).code, 'VO1', '删掉占用 VO1 的旧稿后名额自动释放');
  const supDrafts3 = supplementModel3.writer.calls.filter(call => call.kind === 'draft').map(call => call.payload);
  assert.deepEqual(supDrafts3.map(prompt => (prompt.voiceOverAssignment as { logicalCode?: string } | undefined)?.logicalCode),
    ['VO1']);

  const retryBatch = createBatchProduction(db, 'p', '补写为失败稿保留名额', undefined, { planningMode: 'formula' });
  await seedBatch(retryBatch, { shots: ['g1', 'p1', 'p2', 'p3', 'p4'], voices: ['open', 'end'] });
  const failed = await startViralWriteRun(db, 'p', retryBatch,
    { platformCounts: { 淘宝信息流: 2 }, copies: 1, providerId: 'fake-voice-model' },
    makeModel({ failDraft: payload => (payload.voiceOverAssignment as { logicalCode?: string })?.logicalCode === 'VO3' }).model);
  assert.equal(failed.run!.counts.failed, 1);
  await scheduleViralReview(db, 'p', retryBatch, { model: makeRankingModel().model });
  await supplementViralCopies(db, 'p', retryBatch,
    { platform: '淘宝信息流', count: 1, model: makeWriteAndRankModel().model });
  assert.equal(notesOf(retryBatch, 3).voiceOver, null);
  await retryViralCopy(db, 'p', retryBatch, { runId: failed.run!.id, copyIndex: 2 }, makeModel().model);
  assert.equal((notesOf(retryBatch, 2).voiceOver as { code: string }).code, 'VO3');

  // 补写在等待配镜模型时，另一窗口确认原表。补写应整批撤销，确认的行和公式不动。
  await scheduleViralReview(db, 'p', retryBatch, { model: makeRankingModel().model });
  const raceModel = makeWriteAndRankModel().model;
  await assert.rejects(supplementViralCopies(db, 'p', retryBatch, { platform: '淘宝信息流', count: 1,
    model: { ...raceModel, async complete(input) {
      if (JSON.parse(input.userPrompt).kind === 'viral_ranking') {
        await confirmViralScripts(db, 'p', retryBatch, failed.run!.id);
      }
      return raceModel.complete(input);
    } },
  }), { code: 'conflict' });
  const confirmed = readViralReviewView(db, 'p', retryBatch);
  assert.equal(confirmed.state, 'confirmed');
  assert.equal(confirmed.readyCopyCount, 3);

  console.log('viral-voice-preallocation: 同平台名额预分配、用完转纯配音、追加补写扣减与并发通过');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
