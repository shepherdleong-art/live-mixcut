import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';
import { COPY_PLAN_VERSION, evidenceRefsFromPoints } from '../lib/live-mixcut/viral/copy-plan.ts';

/**
 * 09 审脚本表里修改：真 SQLite、假文本模型。
 *
 * 覆盖：改文案后只重配一行、同一条文案的几份一起改、换镜头后重算报告并标红、
 * 删除文案或份次不进确认、补写用没用过的模板并整批去重、确认后开新修订且旧批次不受影响。
 * 不调用任何真实收费模型。
 */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'viral-review-edit-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY = 'fake-asr-key';
process.env.CREATIVE_STUDIO_VOLC_ASR_URL = 'https://asr-fixture.invalid/transcribe';
delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;
delete process.env.FINAL_EDIT_ALIGNMENT_MODEL;
const db = new Database(path.join(root, 'workbench.db'));

const VO_LINE = '养猫三年，我终于敢买真皮沙发了。';
const VO2_LINE = '预算想买真皮沙发的，机会来了。';
const PLATFORM = '淘宝信息流';
const REF_TEXT = '开头先问：你家客厅是不是也不大？\n中间说：挑沙发那阵子，我跑了很多家店。\n结尾给理由：喜欢就早点下手。';

function line(index: number, text: string, extra: Record<string, unknown> = {}) {
  return {
    index, text, paragraph: extra.paragraph ?? 'selling_point',
    sellingPointIds: extra.sellingPointIds ?? [], isVoiceOver: extra.isVoiceOver ?? false, voIndex: extra.voIndex ?? null,
  };
}

function voLines() {
  return [
    line(1, VO_LINE, { paragraph: 'hook', isVoiceOver: true, voIndex: 0 }),
    line(2, '半青皮这个材质，钥匙划一下也不留印子。', { sellingPointIds: ['sp1'] }),
    line(3, '喜欢就点下方链接。', { paragraph: 'cta' }),
  ];
}

function sellingLines() {
  return [
    line(1, '挑沙发先看皮面。', { paragraph: 'hook' }),
    line(2, '半青皮这个材质，钥匙划一下也不留印子。', { sellingPointIds: ['sp1'] }),
    line(3, '喜欢就点下方链接。', { paragraph: 'cta' }),
  ];
}

/** 配镜用的假模型：按这一行的文案给出编造的候选，并记录调用次数。 */
function makeRankingModel() {
  const calls: string[] = [];
  const model = {
    id: 'fake-ranking', name: '假配镜模型', model: 'fake-ranking/1',
    async complete(input: { userPrompt: string }) {
      const payload = JSON.parse(input.userPrompt) as { lines: Array<{ lineIndex: number; text: string }> };
      calls.push(...payload.lines.map(item => item.text));
      return {
        lines: payload.lines.map(item => {
          if (item.text === VO_LINE) return { lineIndex: item.lineIndex, candidates: [], voiceOverIndex: 0 };
          if (item.text === VO2_LINE) return { lineIndex: item.lineIndex, candidates: [], voiceOverIndex: 1 };
          if (item.text.includes('先看皮面')) {
            return { lineIndex: item.lineIndex, candidates: [{ code: 'P3', score: 9 }, { code: 'G1', score: 8 }], voiceOverIndex: null };
          }
          if (item.text.includes('框架')) {
            return { lineIndex: item.lineIndex, candidates: [{ code: 'P3', score: 9 }, { code: 'P2', score: 5 }], voiceOverIndex: null };
          }
          if (item.text.includes('半青皮')) {
            return { lineIndex: item.lineIndex, candidates: [{ code: 'G1', score: 8 }, { code: 'P1', score: 7 }], voiceOverIndex: null };
          }
          return { lineIndex: item.lineIndex, candidates: [{ code: 'P1', score: 7 }, { code: 'P2', score: 6 }], voiceOverIndex: null };
        }),
      };
    },
  };
  return { model, calls };
}

/** 07 写文案链的假模型：和 copy-run 测试同款回答。 */
function makeCopywriterModel(draftText?: () => string) {
  const calls: string[] = [];
  const counter = { draft: 0 };
  const model = {
    id: 'fake-copywriter', name: '假写文案模型', model: 'fake-copywriter/1',
    async complete(input: { userPrompt: string }) {
      const payload = JSON.parse(input.userPrompt) as Record<string, unknown>;
      const kind = String(payload.kind ?? payload.task ?? '').replace(/^viral_/, '');
      calls.push(kind);
      if (kind === 'point_filter') return { keep: [1, 2] };
      if (kind === 'template_analysis') {
        return { 说话感觉: '像朋友聊天', 开头词: ['你家'], 句长: '短句', 钩子套路: '先问一句', 结尾方式: '给理由', 禁用词: ['绝了'] };
      }
      const withPlan = (reply: unknown): unknown => {
        if (payload.planVersion !== 'copy-plan/1' || !reply || typeof reply !== 'object') return reply;
        const body = reply as { segments?: Array<Record<string, unknown>>; buyerQuestion?: unknown; ending?: unknown };
        if (!Array.isArray(body.segments) || !body.segments.length) return reply;
        const question = payload.buyerQuestion as { id?: string; text?: string } | undefined;
        const evidenceCount = Array.isArray(payload.evidenceRefs) ? payload.evidenceRefs.length : 0;
        const allEvidenceRefs = Array.from({ length: evidenceCount }, (_, index) => index + 1);
        return {
          ...body,
          buyerQuestion: body.buyerQuestion ?? { id: question?.id ?? '', text: question?.text ?? '' },
          ending: body.ending ?? { type: 'cta', text: String(body.segments.at(-1)?.text ?? '') },
          segments: body.segments.map(segment => ({ ...segment,
            evidenceRefs: segment.evidenceRefs ?? allEvidenceRefs, actionRefs: segment.actionRefs ?? [] })),
        };
      };
      if (kind === 'draft') {
        counter.draft += 1;
        const custom = draftText?.();
        if (custom) return withPlan(typeof custom === 'string' ? JSON.parse(custom) : custom);
        return withPlan({
          title: `补写的文案 ${counter.draft}`,
          coverTitleParts: { primary: '补写主标题', secondary: '沙发怎么挑' },
          note: '',
          segments: [
            { label: '钩子', text: VO_LINE, refs: [] },
            { label: '痛点', text: '预算不多，也想买到撑得住场面的真皮沙发。', refs: [1] },
            { label: '卖点', text: '这张沙发用半青皮，坐上去踏实，打理也省心。', refs: [2] },
            { label: '逼单', text: '想要就点下方链接。', refs: [] },
          ],
        });
      }
      if (kind === 'repair') return withPlan(payload.currentDraft);
      throw new Error(`测试没有为 ${kind} 准备回答`);
    },
  };
  return { model, calls };
}

/** 补写要写文案再配镜：同一个假模型按提示词类型分别回答。 */
function makeCombinedModel(draftText?: () => Record<string, unknown>) {
  const writer = makeCopywriterModel(draftText ? () => JSON.stringify(draftText()) : undefined);
  const ranker = makeRankingModel();
  const model = {
    id: 'fake-combined', name: '假组合模型', model: 'fake-combined/1',
    async complete(input: { systemPrompt: string; userPrompt: string }) {
      const payload = JSON.parse(input.userPrompt) as { kind?: string };
      if (String(payload.kind ?? '') === 'viral_ranking') return ranker.model.complete(input);
      return writer.model.complete(input);
    },
  };
  return { model, writerCalls: writer.calls, rankingCalls: ranker.calls };
}

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','审表修改');");
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { organizeFormulaMaterialNotes, readFormulaMaterialNotes } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const { saveFormulaSourceSpeechCache } = await import('../lib/live-mixcut/formula/speech-cache.ts');
  const { captureFormulaSpeechService } = await import('../lib/live-mixcut/formula/speech-provider.ts');
  const { VIDEO_ACTION_ANALYSIS_METHOD: method } = await import('../lib/media-core/adapters/video-analysis.ts');
  const { importViralTemplateLibrary } = await import('../lib/live-mixcut/viral/templates.ts');
  const { scheduleViralReview } = await import('../lib/live-mixcut/viral/schedule.ts');
  const { readViralReviewView } = await import('../lib/live-mixcut/viral/review.ts');
  const { confirmViralScripts } = await import('../lib/live-mixcut/viral/confirm.ts');
  const { readFormulaInputs } = await import('../lib/live-mixcut/formula/import-store.ts');
  const {
    editViralCopyLine, rerankViralCopy, swapViralShot, deleteViralCopy, supplementViralCopies,
    reviseConfirmedViralScripts,
  } = await import('../lib/live-mixcut/viral/review-edit.ts');

  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  // 卖点库（任务级）。
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO live_mixcut_viral_selling_point_libraries
    (id,projectId,revision,sourceFingerprint,modelJson,status,reportJson,createdAt)
    VALUES ('lib-1','p',1,'fp','{}','ready',?,?)`).run(
    JSON.stringify({ pages: [{ pageIndex: 0, filename: 'detail.png', width: 1200, height: 4000, tileCount: 1,
      productName: '云朵沙发', category: '沙发', subCategory: '真皮沙发', brand: '' }] }), now);
  const insertPoint = db.prepare(`INSERT INTO live_mixcut_viral_selling_points
    (id,libraryId,ordinal,title,factText,detail,evidence,limitsJson,checked,createdAt)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  insertPoint.run('sp1', 'lib-1', 0, '半青皮', '采用半青皮，皮面厚 1.2 毫米', '半青皮耐刮', '详情页原文一', '[]', 1, now);
  insertPoint.run('sp2', 'lib-1', 1, '高靠背', '靠背高 97 厘米', '靠背 97 厘米', '详情页原文二', '[]', 1, now);

  // 模板库：J1 可用，J2 占位不可用，J3 可用（补写要用还没用过的模板）。
  const templateBook = new ExcelJS.Workbook();
  const templateSheet = templateBook.addWorksheet('模板');
  templateSheet.addRow(['脚本编号', '类目', '子类目', '模板名称', '标题', '参考文案', '结构拆解', '结构摘要', '模板ID']);
  templateSheet.addRow(['J1', '沙发', '真皮沙发', '云朵真皮沙发', '客厅不大也能放的真皮沙发', REF_TEXT, '钩子>痛点>卖点>逼单', '先问一句再说顾虑', 'tpl-1']);
  templateSheet.addRow(['J2', '沙发', '功能沙发', '占位模板', '占位', '测试文本', '', '', 'tpl-2']);
  templateSheet.addRow(['J3', '沙发', '真皮沙发', '意式极简沙发', '小客厅也能摆的意式沙发',
    '先聊客厅大小，再说皮面怎么挑，最后给一个下单理由。', '钩子>卖点>逼单', '先聊场景再讲材质', 'tpl-3']);
  templateSheet.addRow(['J4', '沙发', '真皮沙发', '奶油风沙发', '奶油风也能撑住客厅',
    '先说奶油风怎么不显脏，再讲皮面，最后给理由。', '钩子>卖点>逼单', '先聊风格再讲材质', 'tpl-4']);
  await importViralTemplateLibrary(db, { bytes: Buffer.from(await templateBook.xlsx.writeBuffer()), filename: '模板.xlsx' });
  const templateIdOf = (name: string) => (db.prepare(
    'SELECT id FROM live_mixcut_viral_template_entries WHERE libraryId=(SELECT id FROM live_mixcut_viral_template_libraries ORDER BY revision DESC LIMIT 1) AND name=?')
    .get(name) as { id: string }).id;
  const j1Id = templateIdOf('云朵真皮沙发');
  const j3Name = '意式极简沙发';

  /** 给一个批次造素材、画面分析、原声。 */
  let seedBatchCounter = 0;
  async function seedBatch(batchId: string) {
    let shotIndex = 0;
    let colorSeed = 0x602040;
    const bind = async (sourcePath: string) => {
      const file = path.join(root, `shot-${seedBatchCounter++}-${shotIndex++}.mp4`);
      colorSeed = (colorSeed + 0x1d47) & 0xffffff;
      await runFfmpeg(['-f', 'lavfi', '-i', `color=0x${colorSeed.toString(16).padStart(6, '0')}:s=64x64:r=24:d=1`,
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
      const assetId = await registerManagedCopy(db, 'p', { sourcePath: file });
      return registerFormulaAssetBinding(db, 'p', batchId, { assetId, sourcePath });
    };
    const g1 = await bind('素材/G1_钩子镜头_悬念-抗造_全平台_单人出镜_猫爪划皮面.mp4');
    const p1 = await bind('素材/P1_产品展示_整体外观_全平台_无人出镜_沙发全景.mp4');
    const p2 = await bind('素材/P2_人物使用-体验_场景-客厅_全平台_单人出镜_全景体验.mp4');
    const p3 = await bind('素材/P3_产品卖点展示_细节-扶手_全平台_无人出镜_扶手特写.mp4');
    const vo1 = await bind(`素材/VO1_通用口播话术_口播-真人_全平台_单人出镜_“${VO_LINE}”.mp4`);
    const vo2 = await bind(`素材/VO2_通用口播话术_口播-真人_全平台_单人出镜_“${VO2_LINE}”.mp4`);
    const notes = readFormulaMaterialNotes(db, 'p', batchId);
    const vision = { id: 'fake-vision', name: '假画面', model: 'fake/1', analyze: async ({ sourceName }: { sourceName?: string | null }) => ({
      method, durationUs: 6_000_000, summary: /G1_|P[345]_/.test(sourceName ?? '') ? '手指抚摸沙发皮面，皮面纹理特写' : '沙发客厅全景', sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [],
      usableRanges: [{ startUs: 0, endUs: 6_000_000, qualityScore: 0.9 }],
      scenes: [{ startUs: 0, endUs: 6_000_000, description: '画面内容', labels: [], qualityScore: 0.9 }], folders: [],
    }) };
    saveFormulaSourceSpeechCache(db, 'p', { contentFingerprint: vo1.contentFingerprint,
      serviceIdentityJson: JSON.stringify(captureFormulaSpeechService().identity),
      result: { algorithmVersion: 'formula-source-speech/1', executionReady: false, assetId: vo1.assetId,
        contentFingerprint: vo1.contentFingerprint, status: 'transcribed', sourceId: 'fixture-source',
        mediaDurationUs: 5_000_000, reviewStatus: 'pending', text: `三二一开始。${VO_LINE}OK.`,
        words: [{ text: '三二一开始', startUs: 0, endUs: 1_200_000 }, { text: '养猫三年', startUs: 1_200_000, endUs: 2_000_000 },
          { text: '我终于敢买真皮沙发了', startUs: 2_000_000, endUs: 3_800_000 }],
        audioStreamIndex: 0, transcriptionIdentity: null } });
    saveFormulaSourceSpeechCache(db, 'p', { contentFingerprint: vo2.contentFingerprint,
      serviceIdentityJson: JSON.stringify(captureFormulaSpeechService().identity),
      result: { algorithmVersion: 'formula-source-speech/1', executionReady: false, assetId: vo2.assetId,
        contentFingerprint: vo2.contentFingerprint, status: 'transcribed', sourceId: 'fixture-source-2',
        mediaDurationUs: 5_000_000, reviewStatus: 'pending', text: `三二一开始。${VO2_LINE}OK.`,
        words: [{ text: '三二一开始', startUs: 0, endUs: 1_200_000 }, { text: '预算想买真皮沙发的', startUs: 1_200_000, endUs: 3_000_000 },
          { text: '机会来了', startUs: 3_000_000, endUs: 4_000_000 }],
        audioStreamIndex: 0, transcriptionIdentity: null } });
    await organizeFormulaMaterialNotes(db, 'p', batchId,
      { expectedRevision: notes.revision, bindingIds: [g1.id, p1.id, p2.id, p3.id, vo1.id, vo2.id] }, vision);
  }

  const frozen = {
    sellingPointLibraryId: 'lib-1', sellingPointRevision: 1,
    points: [
      { id: 'sp1', title: '半青皮', factText: '采用半青皮，皮面厚 1.2 毫米', detail: '半青皮耐刮', limits: [], checked: true },
      { id: 'sp2', title: '高靠背', factText: '靠背高 97 厘米', detail: '靠背 97 厘米', limits: [], checked: true },
    ],
    materialRevision: 1, voLines: [VO_LINE, VO2_LINE], copies: 1,
    durations: { [PLATFORM]: 15 }, platformCounts: { [PLATFORM]: 2 },
    model: { providerId: 'fake-copywriter', providerName: '假写文案模型', model: 'fake-copywriter/1' },
    promptVersion: 'viral-copy-v1', templateSnapshots: {},
  };
  const insertRun = db.prepare(`INSERT INTO live_mixcut_viral_write_runs
    (id,projectId,batchId,sellingPointLibraryId,state,phase,settingsJson,frozenJson,templatePlanJson,countsJson,errorsJson,callCount,message,startedAt,updatedAt)
    VALUES (?,?,?,?,'completed','done','{}',?,'[]',?, '[]',0,NULL,?,?)`);
  const insertScript = db.prepare(`INSERT INTO live_mixcut_viral_scripts
    (id,runId,projectId,batchId,templateEntryId,templateSnapshotJson,platform,copyIndex,ordinal,status,
     title,coverTitleJson,bodyText,linesJson,notesJson,callCount,errorMessage,createdAt,updatedAt)
    VALUES (?,?,?,?,?,?,?,?,?,'ready','标题','{"primary":"","secondary":""}',?,?, '{}',1,NULL,?,?)`);
  function addScripts(batchId: string, runId: string) {
    insertRun.run(runId, 'p', batchId, 'lib-1', JSON.stringify(frozen),
      JSON.stringify({ total: 2, ready: 2, failed: 0, queued: 0, writing: 0 }), now, now);
    const add = (id: string, copyIndex: number, ordinal: number, lines: ReturnType<typeof voLines>) => {
      insertScript.run(id, runId, 'p', batchId, j1Id, JSON.stringify({ id: j1Id, name: '云朵真皮沙发', title: '标题', refText: REF_TEXT,
        structureText: '钩子>痛点>卖点>逼单', structureSummary: '先问一句再说顾虑' }), PLATFORM, copyIndex, ordinal,
        lines.map(item => item.text).join('\n'), JSON.stringify(lines), now, now);
    };
    add(`${runId}-s1`, 1, 0, voLines());
    add(`${runId}-s2`, 2, 0, sellingLines());
    add(`${runId}-s3`, 2, 1, sellingLines());
  }

  const batch = createBatchProduction(db, 'p', '审表修改', undefined, { planningMode: 'formula' });
  await seedBatch(batch);
  addScripts(batch, 'run-edit');
  let ranking = makeRankingModel();
  await scheduleViralReview(db, 'p', batch, { model: ranking.model as never });
  let view = readViralReviewView(db, 'p', batch);
  assert.equal(view.state, 'scheduled');
  const codesOf = (copyIndex: number) => view.films
    .filter(film => film.copyIndex === copyIndex && film.status === 'planned')
    .map(film => film.codes.join(' ')).sort();
  const beforeCopy1 = codesOf(1);
  const beforeCopy2 = codesOf(2);
  assert.equal(beforeCopy1.length, 1);
  assert.equal(beforeCopy2.length, 2);

  // ---------- A. 改一行文案：马上重检查、标需要重配、同一条文案的几份一起改 ----------
  const edited = editViralCopyLine(db, 'p', batch, {
    copyIndex: 2, lineIndex: 2, text: '框架是落叶松实木的。',
  });
  assert.equal(edited.view.edit?.rerankCopyIndexes.includes(2), true, '改过文案的这条要标需要重新配镜');
  assert.equal(edited.view.edit?.rerankCopyIndexes.includes(1), false, '没改的文案不用重配');
  assert.equal(edited.view.state, 'scheduled', '改文案不算整批过期');
  assert.equal(edited.view.canConfirm, true, '需要重新配镜只做提示，不阻止确认');
  assert.match(edited.view.message, /可以确认，确认后按当前镜头生成/, '提示确认后按当前镜头生成');
  const editedFilms = edited.view.films.filter(film => film.copyIndex === 2);
  assert.equal(editedFilms.length, 2);
  assert(editedFilms.every(film => film.needsRerank), '这条文案的几份都标需要重新配镜');
  assert(editedFilms.every(film => film.slots[1].text === '框架是落叶松实木的。'), '同一条文案的几份一起改');
  const checkFlags = editedFilms[0].slots[1].flags;
  assert(checkFlags.some(flag => flag.level === 'red' && flag.text.includes('实木')), '改完马上重跑文案检查');
  assert(edited.view.films.filter(film => film.copyIndex === 1).every(film => !film.needsRerank));

  // ---------- B. 只为改过的那一行调一次排序，再按规矩重选镜头；其他行不动 ----------
  // 只记录没改的行（第 2 行是刚改过的，重配后本来就会换）。
  const beforeRerankCopy2 = edited.view.films.filter(film => film.copyIndex === 2)
    .map(film => [film.slots[0]!.code, film.slots[2]!.code]);
  const grayBeforeRerank = edited.view.report?.flagCounts.gray ?? 0;
  ranking = makeRankingModel();
  const reranked = await rerankViralCopy(db, 'p', batch, { copyIndex: 2, model: ranking.model as never });
  assert.equal(reranked.calls, 1, '只为改过的文案调一次排序');
  assert.deepEqual(reranked.view.edit?.rerankCopyIndexes, [], '重配后不再需要重配');
  assert.equal(reranked.view.canConfirm, true);
  assert.deepEqual(reranked.view.films.filter(film => film.copyIndex === 1)
    .map(film => film.codes.join(' ')).sort(), beforeCopy1, '其他文案的镜头不动');
  assert.deepEqual(reranked.view.films.filter(film => film.copyIndex === 2)
    .map(film => [film.slots[0]!.code, film.slots[2]!.code]), beforeRerankCopy2, '同一条文案没改的行也不动');
  assert.equal(reranked.view.films.flatMap(film => film.slots)
    .filter(slot => slot.flags.some(flag => flag.text.includes('手动指定'))).length, 0,
  '重配一行不给其他行加「手动指定」灰标');
  assert.equal(reranked.view.report?.flagCounts.gray, grayBeforeRerank, '重配一行不增加灰色标记');
  const rerankedCopy2 = reranked.view.films.filter(film => film.copyIndex === 2);
  assert(rerankedCopy2.every(film => film.slots[1].text === '框架是落叶松实木的。'), '改过的文案保留');
  assert(rerankedCopy2.every(film => ['P2', 'P3'].includes(film.slots[1].code)), '改过的那一行按新排序重选');
  view = readViralReviewView(db, 'p', batch);

  // ---------- C. 从候选里换镜头：马上重算报告，违规标红但不拦 ----------
  const beforeSwap = readViralReviewView(db, 'p', batch);
  const copy1Film = beforeSwap.films.find(film => film.copyIndex === 1 && film.status === 'planned')!;
  assert.deepEqual(copy1Film.codes, ['VO1', 'G1', 'P1'], '改文案前 copy1 的镜头');
  assert.equal(copy1Film.slots[1].candidates.some(candidate => candidate.code === 'P1'), true, 'P1 在这一行的候选里');
  const swapped = swapViralShot(db, 'p', batch, { copyIndex: 1, ordinal: 0, lineIndex: 2, code: 'P1' });
  assert.match(swapped.message, /违反规矩/);
  const swappedFilm = swapped.view.films.find(film => film.copyIndex === 1 && film.status === 'planned')!;
  assert.equal(swappedFilm.slots[1].code, 'P1', '手动换的镜头照用');
  assert(swappedFilm.slots.some(slot => slot.flags.some(flag => flag.level === 'red' && flag.text.includes('已经用过'))),
    '违反规矩要标红，但不拦审片人');
  assert.equal(swappedFilm.slots.filter((slot, position) => position !== 1)
    .filter(slot => slot.flags.some(flag => flag.text.includes('手动指定'))).length, 0,
  '换一行镜头不给这条成片其他行加「手动指定」');
  const manualGray = swapped.view.films.flatMap(film => film.slots)
    .filter(slot => slot.flags.some(flag => flag.text.includes('手动指定'))).length;
  assert.equal(manualGray, 1, '整批只有用户换的那一行是手动标记');
  assert((swapped.view.report?.flagCounts.red ?? 0) > (beforeSwap.report?.flagCounts.red ?? 0),
    '换镜头后整批报告马上重算');
  assert.notEqual(swapped.view.report?.maxShotUses, undefined);

  // ---------- D. 删除某一份或整条文案：不进确认，报告重算 ----------
  const plannedBeforeDelete = swapped.view.films.filter(film => film.status === 'planned').length;
  const deletedOne = deleteViralCopy(db, 'p', batch, { copyIndex: 2, ordinal: 1 });
  assert.equal(deletedOne.view.films.filter(film => film.copyIndex === 2).length, 1, '只删这一份');
  assert.equal(deletedOne.view.report?.filmCount, plannedBeforeDelete - 1, '删一份后报告重算');
  const deletedAll = deleteViralCopy(db, 'p', batch, { copyIndex: 1 });
  assert.equal(deletedAll.view.films.some(film => film.copyIndex === 1), false, '整条文案删掉');
  assert.equal(deletedAll.view.report?.filmCount, 1);
  assert.equal(deletedAll.view.canConfirm, true);
  assert.equal(deletedAll.view.films.flatMap(film => film.slots)
    .filter(slot => slot.flags.some(flag => flag.text.includes('手动指定'))).length, 0,
  '删除重算不给剩下的行加「手动指定」');
  const remainingFilm = deletedAll.view.films.find(film => film.status === 'planned')!;

  // 确认：删掉的文案和份次不进确认。
  const confirmed = await confirmViralScripts(db, 'p', batch);
  assert.equal(confirmed.created, true);
  const imported = readFormulaInputs(db, 'p', batch).scripts!;
  assert.equal(imported.rows.length, 1, '删掉的文案和份次不进确认');
  const importedRow = imported.rows[0] as Extract<typeof imported.rows[number], { scriptNumber: string }>;
  assert.equal(importedRow.bodyText, remainingFilm.slots.map(slot => slot.text).join('\n'));

  // ---------- D2. 口播行允许改文案：改完按普通行检查、黄标提醒、需要重新配镜 ----------
  const batchVo = createBatchProduction(db, 'p', '口播改写', undefined, { planningMode: 'formula' });
  await seedBatch(batchVo);
  addScripts(batchVo, 'run-vo');
  await scheduleViralReview(db, 'p', batchVo, { model: makeRankingModel().model as never });
  const beforeVo = readViralReviewView(db, 'p', batchVo);
  assert.equal(beforeVo.films.find(film => film.copyIndex === 1)?.slots[0]?.kind, 'vo', '第 1 条开头是口播行');
  const editedVo = editViralCopyLine(db, 'p', batchVo, { copyIndex: 1, lineIndex: 1, text: '挑沙发先看皮面。' });
  assert(editedVo.view.edit?.rerankCopyIndexes.includes(1), '改了口播行要标需要重新配镜');
  assert.match(editedVo.message, /口播台词被改动/, '保存后说明口播被改动');
  const editedVoSlot = editedVo.view.films.find(film => film.copyIndex === 1)!.slots[0]!;
  assert.equal(editedVoSlot.text, '挑沙发先看皮面。');
  assert(editedVoSlot.flags.some(flag => flag.level === 'yellow' && flag.text.includes('改动了逐字口播台词')),
    '改口播台词给黄标提醒原片可能对不上');
  const storedLines = JSON.parse((db.prepare(`SELECT linesJson FROM live_mixcut_viral_scripts
    WHERE batchId=? AND copyIndex=1 AND ordinal=0`).get(batchVo) as { linesJson: string }).linesJson) as
    Array<{ isVoiceOver: boolean; voIndex: number | null }>;
  assert.equal(storedLines[0]!.isVoiceOver, false, '改完按普通行保存，不再当逐字口播');
  assert.equal(storedLines[0]!.voIndex, null);
  const rerankedVo = await rerankViralCopy(db, 'p', batchVo, { copyIndex: 1, model: makeRankingModel().model as never });
  assert.deepEqual(rerankedVo.view.edit?.rerankCopyIndexes, [], '重配后不再需要重配');
  const rerankedVoSlot = rerankedVo.view.films.find(film => film.copyIndex === 1)!.slots[0]!;
  assert.equal(rerankedVoSlot.kind, 'shot', '口播行改文案后重配成普通镜头行');
  assert(['P3', 'G1'].includes(rerankedVoSlot.code), '改为皮面句后按普通行的皮面候选配镜');
  assert.equal(rerankedVo.view.canConfirm, true);

  // ---------- D3. 有行需要重新配镜也允许确认，按当前镜头生成（P7a） ----------
  const batchConfirm = createBatchProduction(db, 'p', '带重配确认', undefined, { planningMode: 'formula' });
  await seedBatch(batchConfirm);
  addScripts(batchConfirm, 'run-confirm-stale');
  await scheduleViralReview(db, 'p', batchConfirm, { model: makeRankingModel().model as never });
  editViralCopyLine(db, 'p', batchConfirm, { copyIndex: 2, lineIndex: 2, text: '框架是落叶松实木的。' });
  const staleView = readViralReviewView(db, 'p', batchConfirm);
  assert.equal(staleView.canConfirm, true, '需要重新配镜不阻止确认');
  assert.match(staleView.message, /可以确认，确认后按当前镜头生成/);
  const confirmedStale = await confirmViralScripts(db, 'p', batchConfirm);
  assert.equal(confirmedStale.created, true, '带着未重配的行也能确认');
  assert.equal(confirmedStale.view.state, 'confirmed');
  const confirmedRows = readFormulaInputs(db, 'p', batchConfirm).scripts!.rows
    .filter((row): row is Extract<typeof row, { bodyText: string }> => typeof (row as { bodyText?: unknown }).bodyText === 'string');
  assert(confirmedRows.some(row => row.bodyText.includes('框架是落叶松实木的。')), '确认进下游的是当前文案和当前镜头');

  // ---------- E. 确认后再改：开新修订（草稿），旧确认版本和已开始批次不受影响 ----------
  assert.throws(() => editViralCopyLine(db, 'p', batch, { copyIndex: 2, lineIndex: 2, text: '改不了。' }),
    /已确认.*开新修订/);
  const revised = await reviseConfirmedViralScripts(db, 'p', batch);
  assert.ok(revised.revisionSessionId);
  assert.equal(revised.view.state, 'confirmed', '审表仍是已确认状态');
  const inputsAfterRevise = readFormulaInputs(db, 'p', batch);
  assert.equal(inputsAfterRevise.scripts?.sessionId, confirmed.confirmation.sessionId, '旧确认版本仍然生效');
  const draftSession = db.prepare('SELECT state,previewJson FROM live_mixcut_formula_import_sessions WHERE id=?')
    .get(revised.revisionSessionId) as { state: string; previewJson: string };
  assert.equal(draftSession.state, 'draft', '新修订先是草稿');
  assert.equal((JSON.parse(draftSession.previewJson) as { revisionOf: string }).revisionOf, confirmed.confirmation.sessionId);
  const revisedAgain = await reviseConfirmedViralScripts(db, 'p', batch);
  assert.equal(revisedAgain.revisionSessionId, revised.revisionSessionId, '重复开修订返回同一份草稿');

  // ---------- F. 补写：用没用过的模板，走 07 的写法，写完自动配镜，整批去重 ----------
  const batchB = createBatchProduction(db, 'p', '补写', undefined, { planningMode: 'formula' });
  await seedBatch(batchB);
  addScripts(batchB, 'run-supp');
  await scheduleViralReview(db, 'p', batchB, { model: makeRankingModel().model as never });
  // 先删掉一条再补写：删掉的份次还占着编号，补写要接着往后排。
  deleteViralCopy(db, 'p', batchB, { copyIndex: 2 });
  const beforeSupplement = readViralReviewView(db, 'p', batchB);
  assert.equal(beforeSupplement.films.filter(film => film.status === 'planned').length, 1);
  assert.equal(beforeSupplement.edit?.unusedTemplatesByPlatform[PLATFORM], 2, '这次运行还有两个没用过的可用模板');
  assert.deepEqual(beforeSupplement.edit?.platforms, [PLATFORM]);
  const combined = makeCombinedModel(() => ({
    title: '补写的新沙发文案', coverTitleParts: { primary: '补写主标题', secondary: '沙发怎么挑' }, note: '',
    segments: [
      { label: '钩子', text: VO2_LINE, refs: [] },
      { label: '痛点', text: '客厅不大，又怕真皮沙发显笨重。', refs: [1] },
      { label: '卖点', text: '这张用的半青皮，摸上去细腻，打理起来也方便。', refs: [2] },
      { label: '逼单', text: '想换沙发的点下方链接。', refs: [] },
    ],
  }));
  const supplemented = await supplementViralCopies(db, 'p', batchB, {
    platform: PLATFORM, count: 1, model: combined.model as never,
  });
  assert.equal(supplemented.written, 1);
  assert.match(supplemented.message, /意式极简沙发/, '补写用的是这次运行没用过的模板');
  const afterSupplement = supplemented.view;
  assert.equal(afterSupplement.state, 'scheduled');
  assert.equal(afterSupplement.readyCopyCount, beforeSupplement.readyCopyCount + 1);
  assert.equal(afterSupplement.edit?.unusedTemplatesByPlatform[PLATFORM], 1, '补写用掉一个没用过的模板');
  const newFilm = afterSupplement.films.find(film => film.copyIndex === 3)!;
  assert.equal(newFilm.templateName, j3Name);
  assert.equal(newFilm.status, 'planned', '补写自动配好镜头');
  assert(newFilm.slots.length > 0);
  assert.equal(afterSupplement.report?.filmCount, beforeSupplement.report!.filmCount + 1, '补写后整批报告重算');
  assert.equal(afterSupplement.films.flatMap(film => film.slots)
    .filter(slot => slot.flags.some(flag => flag.text.includes('手动指定'))).length, 0,
  '补写重算不给已有成片加「手动指定」');

  // 整批去重：补写内容复刻已有文案时判失败，且不留下半条。
  const duplicate = makeCombinedModel(() => ({
    title: '重复文案标题', coverTitleParts: { primary: '重复', secondary: '沙发' }, note: '',
    segments: [
      { label: '钩子', text: VO2_LINE, refs: [] },
      { label: '痛点', text: '挑沙发先看皮面。', refs: [] },
      { label: '卖点', text: '半青皮这个材质，钥匙划一下也不留印子。', refs: [1] },
      { label: '逼单', text: '喜欢就点下方链接。', refs: [] },
    ],
  }));
  await assert.rejects(() => supplementViralCopies(db, 'p', batchB, {
    platform: PLATFORM, count: 1, model: duplicate.model as never,
  }), /太像|重复/);
  assert.equal(readViralReviewView(db, 'p', batchB).readyCopyCount, afterSupplement.readyCopyCount,
    '失败的补写不留半条');

  const currentLibrary = db.prepare('SELECT libraryId FROM live_mixcut_viral_template_entries WHERE id=?')
    .get(j1Id) as { libraryId: string };
  db.prepare("UPDATE live_mixcut_viral_template_entries SET scriptCode='DJ381' WHERE libraryId=? AND scriptCode='J4'")
    .run(currentLibrary.libraryId);
  db.prepare("UPDATE live_mixcut_viral_template_entries SET status='usable', scriptCode='DJ382', category='床' WHERE libraryId=? AND scriptCode='J2'")
    .run(currentLibrary.libraryId);
  db.prepare('UPDATE live_mixcut_viral_write_runs SET frozenJson=? WHERE id=?')
    .run(JSON.stringify({ ...frozen, templateCategory: '沙发', platformCounts: { [PLATFORM]: 1, 抖音: 1 } }), 'run-supp');
  const mixedSupplement = readViralReviewView(db, 'p', batchB);
  assert.deepEqual(mixedSupplement.edit?.unusedTemplatesByPlatform, { [PLATFORM]: 0, 抖音: 1 },
    '补写数量按所选平台和类目，床类 DJ 不计入沙发补写');
  await assert.rejects(() => supplementViralCopies(db, 'p', batchB, {
    platform: '抖音', count: 2, model: combined.model as never,
  }), /还有 1 个/);

  // ---------- G. 05 新计划稿：改一句只重验受影响行/本条，不调模型、不重识别原片；名额释放随 notes 回读 ----------
  const planPoints = [
    { id: 'sp1', title: '半青皮', factText: '采用半青皮，皮面厚 1.2 毫米', evidenceQuote: '采用半青皮，皮面厚 1.2 毫米',
      detail: '半青皮耐刮', limits: [{ kind: 'spec' as const, text: '皮面厚 1.2 毫米' }], checked: true },
    { id: 'sp2', title: '高靠背', factText: '靠背高 97 厘米', evidenceQuote: '靠背高 97 厘米',
      detail: '高靠背', limits: [], checked: true },
  ];
  const planEvidence = evidenceRefsFromPoints(planPoints);
  const planItemFor = (copyIndex: number, pointId: 'sp1' | 'sp2') => {
    const point = planPoints.find(item => item.id === pointId)!;
    const ref = planEvidence.find(item => item.pointId === pointId)!;
    const question = { id: `bq:${pointId}`, pointId, topic: point.title, text: `这款的${point.title}到底怎么样？`,
      source: 'detail' as const, evidenceQuote: ref.evidenceQuote };
    return {
      copyIndex, platform: PLATFORM, templateEntryId: j1Id, templateName: '云朵真皮沙发', templateFingerprint: 'x',
      planVersion: COPY_PLAN_VERSION, primaryPointId: pointId, buyerQuestion: question, evidenceRefs: planEvidence,
      candidateActions: [], ending: { kind: 'action_cta' as const, questionId: question.id,
        textNeed: `收束「${question.text}」并给行动引导`, source: 'derived' as const },
      coverage: { complete: true, reasons: [] },
    };
  };
  const planFrozen = { ...frozen, structureVersion: 'viral-write-frozen/3', planVersion: COPY_PLAN_VERSION, points: planPoints };
  const batchPlan = createBatchProduction(db, 'p', '计划改稿重验', undefined, { planningMode: 'formula' });
  await seedBatch(batchPlan);
  addScripts(batchPlan, 'run-plan');
  db.prepare('UPDATE live_mixcut_viral_write_runs SET frozenJson=?, templatePlanJson=? WHERE id=?')
    .run(JSON.stringify(planFrozen), JSON.stringify([planItemFor(2, 'sp1')]), 'run-plan');
  // 给第 1 条记上已采用的口播占用：改掉该行后应释放 notes.voiceOver。
  db.prepare('UPDATE live_mixcut_viral_scripts SET notesJson=? WHERE id=?')
    .run(JSON.stringify({ voiceOver: { code: 'VO1', line: VO_LINE } }), 'run-plan-s1');
  await scheduleViralReview(db, 'p', batchPlan, { model: makeRankingModel().model as never });
  const editedPlan = editViralCopyLine(db, 'p', batchPlan, {
    copyIndex: 2, lineIndex: 2, text: '现场实测高靠背 97 厘米，坐下去很舒服。',
  });
  assert.equal(editedPlan.calls, 0, '改一句只做本地重验，不调模型重写，也不重识别整批原片');
  assert.equal(editedPlan.view.edit?.rerankCopyIndexes.includes(2), true);
  assert.equal(editedPlan.view.edit?.rerankCopyIndexes.includes(1), false, '没改的文案不用重新配镜');
  const editedPlanFilm = editedPlan.view.films.find(film => film.copyIndex === 2 && film.status === 'planned')!;
  const editedPlanFlags = editedPlanFilm.slots.find(slot => slot.text.includes('现场实测'))!.flags;
  assert(editedPlanFlags.some(flag => flag.level === 'red' && flag.text.includes('写稿计划') && /现场实测/.test(flag.text)),
    '把原文参数写成现场实测 → 审表标红');
  assert(editedPlanFlags.some(flag => flag.level === 'red' && flag.text.includes('买家问题')),
    '把回答本题主卖点的那句改走 → 标出未回答问题');
  assert(editedPlanFlags.some(flag => flag.level === 'red' && flag.text.includes('原文')), '数字/原文依据不符也标出');
  const editedVoiceNotes = editViralCopyLine(db, 'p', batchPlan, {
    copyIndex: 1, lineIndex: 1, text: '今天先聊沙发的皮面。',
  });
  assert.equal(editedVoiceNotes.calls, 0);
  const releasedNote = JSON.parse((db.prepare('SELECT notesJson FROM live_mixcut_viral_scripts WHERE id=?')
    .get('run-plan-s1') as { notesJson: string }).notesJson);
  assert.equal(Object.prototype.hasOwnProperty.call(releasedNote, 'voiceOver'), false,
    '原已采用的口播被改掉后，notes 里的名额占用释放');

  // 补写（新计划冻结）：删除释放已用问题；补写沿用未删除稿的占用，优先补未用问题，回读计划回执；模型 skip 时名额释放。
  const batchPlanSup = createBatchProduction(db, 'p', '计划补写', undefined, { planningMode: 'formula' });
  await seedBatch(batchPlanSup);
  addScripts(batchPlanSup, 'run-plan-sup');
  db.prepare('UPDATE live_mixcut_viral_write_runs SET frozenJson=?, templatePlanJson=? WHERE id=?')
    .run(JSON.stringify(planFrozen), JSON.stringify([planItemFor(2, 'sp2')]), 'run-plan-sup');
  db.prepare('UPDATE live_mixcut_viral_scripts SET notesJson=? WHERE id=?').run(JSON.stringify({
    planVersion: COPY_PLAN_VERSION, primaryPointId: 'sp1', questionId: 'bq:sp1',
    buyerQuestion: planItemFor(1, 'sp1').buyerQuestion,
  }), 'run-plan-sup-s1');
  db.prepare('UPDATE live_mixcut_viral_scripts SET notesJson=? WHERE id=?').run(JSON.stringify({
    planVersion: COPY_PLAN_VERSION, primaryPointId: 'sp2', questionId: 'bq:sp2',
    buyerQuestion: planItemFor(2, 'sp2').buyerQuestion,
  }), 'run-plan-sup-s2');
  await scheduleViralReview(db, 'p', batchPlanSup, { model: makeRankingModel().model as never });
  deleteViralCopy(db, 'p', batchPlanSup, { copyIndex: 1 });
  const planSuppModel = makeCombinedModel(() => ({
    title: '补写按计划轮换', coverTitleParts: { primary: '皮面怎么选', secondary: '看原文' },
    note: '按未用问题补写。', voiceOverDecision: 'skip', voiceOverReason: '这段原声接不上本稿',
    segments: [
      { label: '钩子', text: '挑沙发之前先看看家里的空间。', refs: [] },
      { label: '痛点', text: '小客厅摆沙发，最怕买回来显得笨重又挡路。', refs: [] },
      { label: '卖点', text: '这款用半青皮，皮面厚 1.2 毫米，纹理看得清楚。', refs: [1] },
      { label: '逼单', text: '想看细节就点下方链接。', refs: [] },
    ],
  }));
  const plannedSup = await supplementViralCopies(db, 'p', batchPlanSup, {
    platform: PLATFORM, count: 1, model: planSuppModel.model as never,
  });
  assert.equal(plannedSup.written, 1);
  const plannedSupNotes = JSON.parse((db.prepare(`SELECT notesJson FROM live_mixcut_viral_scripts
    WHERE runId='run-plan-sup' AND copyIndex=3 AND ordinal=0`).get() as { notesJson: string }).notesJson);
  assert.equal(plannedSupNotes.planVersion, COPY_PLAN_VERSION);
  assert.equal(plannedSupNotes.primaryPointId, 'sp1', '删除 sp1 旧稿释放占用后，补写优先补未用问题');
  assert.equal(plannedSupNotes.questionId, 'bq:sp1');
  assert.equal(plannedSupNotes.buyerQuestion.text, planItemFor(1, 'sp1').buyerQuestion.text);
  assert.equal(plannedSupNotes.ending.questionId, 'bq:sp1');
  assert.equal(plannedSupNotes.voiceOver, null, '模型 skip 未采用预分配原声 → 名额释放不占用');
  assert(Array.isArray(plannedSupNotes.planChecks));
  assert.equal(plannedSup.view.edit?.rerankCopyIndexes.length, 0);

  console.log('viral-review-edit: 改文案只重配一行、几份一起改、换镜头、删除、补写、确认后开新修订通过');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
