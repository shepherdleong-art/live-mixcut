import { seedLiveMixcutProjects, seedFormulaManualRanges } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';

/**
 * 08 审脚本表与确认：真 SQLite、假文本模型。
 *
 * 覆盖：审表视图字段、导入脚本表的同样数字、未确认前第二步没有脚本输入、
 * 确认后进入下游的六列和等价导入一致、确认幂等、确认后第二步列出脚本。
 */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'viral-review-confirm-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY = 'fake-asr-key';
process.env.CREATIVE_STUDIO_VOLC_ASR_URL = 'https://asr-fixture.invalid/transcribe';
delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;
delete process.env.FINAL_EDIT_ALIGNMENT_MODEL;
const db = new Database(path.join(root, 'workbench.db'));

const VO_LINE = '养猫三年，我终于敢买真皮沙发了。';

function line(index: number, text: string, extra: Record<string, unknown> = {}) {
  return {
    index, text, paragraph: extra.paragraph ?? 'selling_point',
    sellingPointIds: extra.sellingPointIds ?? [], isVoiceOver: extra.isVoiceOver ?? false, voIndex: extra.voIndex ?? null,
  };
}

function linesOf(kind: 'vo' | 'selling') {
  if (kind === 'vo') return [
    line(1, VO_LINE, { paragraph: 'hook', isVoiceOver: true, voIndex: 0 }),
    line(2, '半青皮这个材质，钥匙划一下也不留印子。', { sellingPointIds: ['sp1'] }),
    line(3, '喜欢就点下方链接。', { paragraph: 'cta' }),
  ];
  return [
    line(1, '挑沙发先看皮面。', { paragraph: 'hook' }),
    line(2, '半青皮这个材质，钥匙划一下也不留印子。', { sellingPointIds: ['sp1'] }),
    line(3, '喜欢就点下方链接。', { paragraph: 'cta' }),
  ];
}

function makeRankingModel() {
  return {
    id: 'fake-ranking', name: '假配镜模型', model: 'fake-ranking/1',
    async complete(input: { userPrompt: string }) {
      const payload = JSON.parse(input.userPrompt) as { lines: Array<{ lineIndex: number; text: string }> };
      return {
        lines: payload.lines.map(item => {
          if (item.text === VO_LINE) return { lineIndex: item.lineIndex, candidates: [], voiceOverIndex: 0 };
          if (item.text.includes('半青皮')) {
            return { lineIndex: item.lineIndex, candidates: [{ code: 'G1', score: 8 }, { code: 'P1', score: 7 }], voiceOverIndex: null };
          }
          return { lineIndex: item.lineIndex, candidates: [{ code: 'P1', score: 7 }, { code: 'P2', score: 6 }], voiceOverIndex: null };
        }),
      };
    },
  };
}

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','审表确认');");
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
  const { compareSellingPointsWithMaterials } = await import('../lib/live-mixcut/viral/comparisons.ts');
  const { scheduleViralReview } = await import('../lib/live-mixcut/viral/schedule.ts');
  const { readViralReviewView } = await import('../lib/live-mixcut/viral/review.ts');
  const { confirmViralScripts, prepareViralDraftGeneration } = await import('../lib/live-mixcut/viral/confirm.ts');
  const { createFormulaImportSession, confirmFormulaImportSession, readFormulaInputs, editFormulaScriptRow } =
    await import('../lib/live-mixcut/formula/import-store.ts');
  const { reviseConfirmedViralScripts } = await import('../lib/live-mixcut/viral/review-edit.ts');
  const { readFormulaSettings, saveFormulaSettings } = await import('../lib/live-mixcut/formula/settings-store.ts');
  const { defaultFormulaProductionSettings } = await import('../lib/live-mixcut/formula/production-settings.ts');
  const { createFormulaGenerationRequest } = await import('../lib/live-mixcut/formula/generation.ts');

  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);

  // 任务级卖点库（三个批次共用）。
  const now = new Date().toISOString();
  const libraryId = 'lib-1';
  db.prepare(`INSERT INTO live_mixcut_viral_selling_point_libraries
    (id,projectId,revision,sourceFingerprint,modelJson,status,reportJson,createdAt)
    VALUES (?,'p',1,'fp','{}','ready',?,?)`).run(libraryId,
    JSON.stringify({ pages: [{ pageIndex: 0, filename: 'detail.png', width: 1200, height: 4000, tileCount: 1, productName: '云朵沙发', category: '沙发', brand: '' }] }), now);
  const insertPoint = db.prepare(`INSERT INTO live_mixcut_viral_selling_points
    (id,libraryId,ordinal,title,factText,detail,evidence,limitsJson,checked,createdAt)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  insertPoint.run('sp1', libraryId, 0, '半青皮', '采用半青皮，皮面厚 1.2 毫米', '半青皮耐刮', '详情页原文一', '[]', 1, now);
  insertPoint.run('sp2', libraryId, 1, '高靠背', '靠背高 97 厘米', '靠背 97 厘米', '详情页原文二', '[]', 1, now);

  let seedBatchCounter = 0;
  /** 给一个批次造素材、画面分析、原声和 06 对照。 */
  async function seedBatch(batchId: string) {
    let shotIndex = 0;
    let colorSeed = 0x204020;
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
    const notes = readFormulaMaterialNotes(db, 'p', batchId);
    const vision = { id: 'fake-vision', name: '假画面', model: 'fake/1', analyze: async ({ sourceName }: { sourceName?: string | null }) => ({
      method, durationUs: 6_000_000, summary: /G1_|P[345]_/.test(sourceName ?? '') ? '沙发皮面纹理特写' : '沙发客厅全景', sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [],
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
    await organizeFormulaMaterialNotes(db, 'p', batchId,
      { expectedRevision: notes.revision, bindingIds: [g1.id, p1.id, p2.id, p3.id, vo1.id] }, vision);
    seedFormulaManualRanges({ db }, 'p', batchId);
    const comparisonModel = {
      id: 'fake-compare', name: '假对照', model: 'fake-compare/1',
      async complete() { return { matches: [{ pointId: 'SP1', materialCodes: ['G1'] }] }; },
    };
    await compareSellingPointsWithMaterials(db, 'p', batchId, { libraryId, model: comparisonModel });
  }

  const insertRun = db.prepare(`INSERT INTO live_mixcut_viral_write_runs
    (id,projectId,batchId,sellingPointLibraryId,state,phase,settingsJson,frozenJson,templatePlanJson,countsJson,errorsJson,callCount,message,startedAt,updatedAt)
    VALUES (?,?,?,?,'completed','done','{}',?,'[]','{}','[]',0,NULL,?,?)`);
  const insertScript = db.prepare(`INSERT INTO live_mixcut_viral_scripts
    (id,runId,projectId,batchId,templateEntryId,templateSnapshotJson,platform,copyIndex,ordinal,status,
     title,coverTitleJson,bodyText,linesJson,notesJson,callCount,errorMessage,createdAt,updatedAt)
    VALUES (?,?,?,?,NULL,?,?,?,?,'ready','标题','{"primary":"","secondary":""}',?,?,'{}',1,NULL,?,?)`);
  function addScripts(batchId: string, runId: string) {
    const frozen = { voLines: [VO_LINE], copies: 1, points: [], sellingPointLibraryId: libraryId,
      sellingPointRevision: 1, materialRevision: 1, durations: {}, platformCounts: {},
      model: { providerId: 'fake-ranking', providerName: '假配镜模型', model: 'fake-ranking/1' },
      promptVersion: 'viral-copy-v1', templateSnapshots: {} };
    insertRun.run(runId, 'p', batchId, libraryId, JSON.stringify(frozen), now, now);
    const add = (id: string, copyIndex: number, kind: 'vo' | 'selling', platform: string) => {
      const lines = linesOf(kind);
      insertScript.run(id, runId, 'p', batchId, JSON.stringify({ name: '云朵真皮沙发' }), platform, copyIndex, 0,
        lines.map(item => item.text).join('\n'), JSON.stringify(lines), now, now);
    };
    add(`${runId}-s1`, 1, 'vo', '淘宝信息流');
    add(`${runId}-s2`, 2, 'selling', '淘宝信息流');
  }

  /** 给一个批次导入一份两行脚本表（作为基线）。 */
  async function importBaseline(batchId: string) {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('脚本');
    sheet.addRow(['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案']);
    sheet.addRow([1, '淘宝信息流', 2, 15, 'G1 VO1', '别家模板的文案一。']);
    sheet.addRow([2, '淘宝信息流', 2, 15, 'P1 P2', '别家模板的文案二。']);
    const inputs = readFormulaInputs(db, 'p', batchId);
    const session = await createFormulaImportSession(db, 'p', batchId, {
      kind: 'scripts', filename: '旧脚本表.xlsx', bytes: Buffer.from(await workbook.xlsx.writeBuffer()),
      expectedRevision: inputs.revision,
    });
    confirmFormulaImportSession(db, 'p', batchId, session.id, { expectedRevision: inputs.revision, excludedKeys: [] });
    return session.id;
  }

  // ---------- A. 导入过脚本表的批次：报告并列基线 ----------
  const batchA = createBatchProduction(db, 'p', '有基线', undefined, { planningMode: 'formula' });
  await seedBatch(batchA);
  await importBaseline(batchA);
  addScripts(batchA, 'run-a');
  await scheduleViralReview(db, 'p', batchA, { model: makeRankingModel() as never });
  const viewA = readViralReviewView(db, 'p', batchA);
  assert.equal(viewA.state, 'scheduled');
  assert(viewA.importedBaseline, '导入过脚本表的批次要有基线');
  assert.equal(viewA.importedBaseline!.filename, '旧脚本表.xlsx');
  assert.equal(viewA.importedBaseline!.filmCount, 2);
  assert.equal(viewA.importedBaseline!.sharedNonVoPairCount, 1);
  assert.equal(viewA.importedBaseline!.sharedNonVoDistribution.length, 4);
  assert.equal(viewA.report?.filmCount, viewA.films.filter(film => film.status === 'planned').length);
  db.prepare(`UPDATE live_mixcut_viral_scripts SET arrangementJson=json_set(arrangementJson,'$.version','viral-arrangement/1')
    WHERE runId=?`).run('run-a');
  assert.equal(readViralReviewView(db, 'p', batchA).state, 'needs_schedule', '未确认的旧版配镜需要重排');

  // ---------- A2. 勾选优先：未勾选旧稿不抢勾选脚本的口播名额 ----------
  const batchD = createBatchProduction(db, 'p', '勾选优先', undefined, { planningMode: 'formula' });
  await seedBatch(batchD);
  const priorityRunId = 'run-priority';
  {
    const frozen = { voLines: [VO_LINE], copies: 1, points: [], sellingPointLibraryId: libraryId,
      sellingPointRevision: 1, materialRevision: 1, durations: {}, platformCounts: {},
      model: { providerId: 'fake-ranking', providerName: '假配镜模型', model: 'fake-ranking/1' },
      promptVersion: 'viral-copy-v1', templateSnapshots: {} };
    insertRun.run(priorityRunId, 'p', batchD, libraryId, JSON.stringify(frozen), now, now);
    for (const [suffix, copyIndex, ordinal] of [['s1', 1, 0], ['s2', 2, 0], ['s3', 2, 2]] as const) {
      const lines = linesOf('vo');
      insertScript.run(`${priorityRunId}-${suffix}`, priorityRunId, 'p', batchD, JSON.stringify({ name: '云朵真皮沙发' }),
        '淘宝信息流', copyIndex, ordinal, lines.map(item => item.text).join('\n'), JSON.stringify(lines), now, now);
    }
  }
  assert.equal(readViralReviewView(db, 'p', batchD).state, 'needs_schedule');
  // 上一次配镜把 VO1 给了第一条。这次只勾第 2 条的最后一份，中间一份已删除。
  const previous = await scheduleViralReview(db, 'p', batchD, { expectedRunId: priorityRunId });
  assert.equal(previous.films[0]!.slots[0]!.code, 'VO1');
  let rankedDrafts = 0;
  const generationModel = makeRankingModel();
  await assert.rejects(prepareViralDraftGeneration(db, 'p', batchD, {
    runId: priorityRunId, scriptIds: [`${priorityRunId}-s3`], updatedAtById: { [`${priorityRunId}-s3`]: 'earlier' },
    model: { ...generationModel, async complete() { throw new Error('陈旧的人工审稿不应配镜'); } },
  }), /其他窗口更新/);
  const prepared = await prepareViralDraftGeneration(db, 'p', batchD, {
    model: { ...generationModel, id: 'selected-model', async complete(input: { userPrompt: string }) {
      rankedDrafts++;
      return generationModel.complete(input);
    } },
    runId: priorityRunId, scriptIds: [`${priorityRunId}-s3`],
  });
  assert.equal(rankedDrafts, 1, '点击生成应对勾选的稿件做逐句配镜');
  assert.deepEqual(prepared.scriptNumbers, ['3'], '脚本表序号仍按原文案序号与份次稳定映射');
  const priorityView = readViralReviewView(db, 'p', batchD);
  const selectedFilm = priorityView.films.find(film => film.copyIndex === 2 && film.ordinal === 2)!;
  const unselectedFilm = priorityView.films.find(film => film.copyIndex === 1)!;
  assert.equal(selectedFilm.status, 'planned');
  assert.equal(selectedFilm.slots[1]!.code, 'G1', '皮面抗划句使用模型选出的演示镜头');
  assert.ok(selectedFilm.slots[1]!.candidates.length, '不能把空候选的备用编号当作配镜结果');
  assert.equal(selectedFilm.copy, 3, '中间份次被删除后，审脚本表仍显示原始份次');
  assert.equal(selectedFilm.slots[0]!.kind, 'vo', '勾选的脚本优先拿到口播镜头');
  assert.equal(selectedFilm.slots[0]!.code, 'VO1');
  assert.equal(unselectedFilm.status, 'planned', '未勾选旧稿降级成普通镜头，不再少出');
  assert.equal(unselectedFilm.slots[0]!.kind, 'shot', '未勾选旧稿不抢占勾选脚本的口播名额');
  assert.ok(!unselectedFilm.formula.includes('VO1'));
  assert.equal(priorityView.films[1]!.slots[0]!.kind, 'shot', '同一文案未勾选的第一份也要让出口播名额');

  db.prepare(`UPDATE live_mixcut_viral_scripts SET arrangementJson=json_set(arrangementJson,'$.version','viral-arrangement/1')
    WHERE runId=?`).run(priorityRunId);
  const legacyReview = readViralReviewView(db, 'p', batchD);
  assert.deepEqual(legacyReview.films, priorityView.films, '已确认的旧版配镜仍可查看已交付的编号公式');

  // ---------- B. 没有导入脚本表的批次：确认前第二步没有脚本输入 ----------
  const batchB = createBatchProduction(db, 'p', '无基线', undefined, { planningMode: 'formula' });
  await seedBatch(batchB);
  addScripts(batchB, 'run-b');
  assert.equal(readFormulaInputs(db, 'p', batchB).scripts, null, '确认前没有脚本输入');
  assert.equal(readFormulaSettings(db, 'p', batchB).scriptsSessionId, null);
  await assert.rejects(createFormulaGenerationRequest(db, 'p', batchB, {
    requestKey: 'before-confirm', expectedInputRevision: 0, settingsId: 'missing',
  }), /脚本、素材或设置已变化/, '确认前生成检查要拦住');

  await scheduleViralReview(db, 'p', batchB, { model: makeRankingModel() as never });
  const viewB = readViralReviewView(db, 'p', batchB);
  assert.equal(viewB.importedBaseline, null, '没导入过脚本表就没有基线');
  assert.equal(viewB.canConfirm, true);
  // 审表字段齐全：模板来源、平台、份次、预估时长、编号公式；每行文案/镜头/贴合分/标记。
  const film = viewB.films.find(item => item.status === 'planned')!;
  assert(film.templateName);
  assert(film.platform);
  assert(film.copy >= 1);
  assert(film.estimatedSeconds > 0);
  assert(film.formula.includes(' '));
  assert(film.slots[0]!.text);
  assert(film.slots[0]!.code);
  assert(film.slots[0]!.description !== undefined);
  assert(film.slots[0]!.usableSeconds !== null);
  const shotSlot = film.slots.find(slot => slot.kind === 'shot')!;
  assert.equal(typeof shotSlot.score, 'number');
  assert.equal(typeof shotSlot.rank, 'number');
  // 卖点依据（P1）：每行带上引用的卖点编号和标题；没引用时是空数组（界面显示「无」）。
  const basisSlot = film.slots.find(slot => slot.sellingPointIds.length > 0)!;
  assert.deepEqual(basisSlot.sellingPointIds, ['sp1']);
  assert.deepEqual(basisSlot.sellingPointTitles, ['半青皮']);
  const noBasisSlot = film.slots.find(slot => slot.sellingPointIds.length === 0)!;
  assert.deepEqual(noBasisSlot.sellingPointTitles, []);

  // 确认：六列写进现有脚本导入。
  const confirmed = await confirmViralScripts(db, 'p', batchB);
  assert.equal(confirmed.created, true);
  assert.equal(confirmed.view.state, 'confirmed');
  const importedB = readFormulaInputs(db, 'p', batchB).scripts!;
  const plannedCount = viewB.films.filter(item => item.status === 'planned').length;
  assert.equal(importedB.rows.length, plannedCount);
  assert.equal(readFormulaSettings(db, 'p', batchB).scriptsSessionId, confirmed.confirmation.sessionId);
  assert.equal(readFormulaSettings(db, 'p', batchB).scripts.length, plannedCount, '确认后第二步列出这些脚本');
  // 每行都是六列、平台/时长/公式/文案来自审表。
  const firstRow = importedB.rows[0]!;
  assert('scriptNumber' in firstRow);
  assert.equal(firstRow.origin, 'ai_script', 'AI 写稿按单行标记来源');
  assert.equal(firstRow.requiresLineMatching, true, 'AI 稿进入生成时仍逐句配镜');
  assert.equal(firstRow.title, '标题', 'AI 稿独立标题随确认保留');
  assert.equal(firstRow.platform, viewB.films.find(item => item.status === 'planned')!.platform);
  assert(firstRow.codes.length === viewB.films.find(item => item.status === 'planned')!.codes.length);
  assert.equal(firstRow.bodyText, viewB.films.find(item => item.status === 'planned')!.slots.map(slot => slot.text).join('\n'));

  // 与等价导入完全一致：把审表里的六列另存一份，导进另一个批次比较。
  const batchC = createBatchProduction(db, 'p', '等价导入', undefined, { planningMode: 'formula' });
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('脚本');
  sheet.addRow(['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案']);
  let seq = 0;
  for (const item of viewB.films.filter(filmItem => filmItem.status === 'planned')) {
    seq += 1;
    sheet.addRow([seq, item.platform, item.slots.length, Math.max(1, Math.round(item.estimatedSeconds)), item.formula,
      item.slots.map(slot => slot.text).join('\n')]);
  }
  const inputsC = readFormulaInputs(db, 'p', batchC);
  const sessionC = await createFormulaImportSession(db, 'p', batchC, {
    kind: 'scripts', filename: '等价脚本表.xlsx', bytes: Buffer.from(await workbook.xlsx.writeBuffer()),
    expectedRevision: inputsC.revision,
  });
  confirmFormulaImportSession(db, 'p', batchC, sessionC.id, { expectedRevision: inputsC.revision, excludedKeys: [] });
  const importedC = readFormulaInputs(db, 'p', batchC).scripts!;
  const normalize = (rows: typeof importedB.rows) => rows.map(row => {
    const script = row as Extract<typeof row, { scriptNumber: string }>;
    return { scriptNumber: script.scriptNumber, platform: script.platform, targetDurationSec: script.targetDurationSec,
      bodyText: script.bodyText, formula: script.formula, codes: script.codes };
  });
  assert.deepEqual(normalize(importedB.rows), normalize(importedC.rows), '确认后的脚本行要和等价导入完全一样');
  // 选片和定声音读到的脚本内容也一致。
  const settingsRows = (batch: string) => readFormulaSettings(db, 'p', batch).scripts.map(script => ({
    scriptNumber: script.scriptNumber, platform: script.platform, targetDurationSec: script.targetDurationSec,
    bodyText: script.bodyText, codes: [...script.codes],
  }));
  assert.deepEqual(settingsRows(batchB), settingsRows(batchC), '第二步选片和定声音读到的脚本内容一致');

  // 确认幂等：再点一次不生成新导入，返回同一条确认记录。
  const again = await confirmViralScripts(db, 'p', batchB);
  assert.equal(again.created, false);
  assert.equal(again.confirmation.sessionId, confirmed.confirmation.sessionId);
  assert.equal((db.prepare('SELECT count(*) AS n FROM live_mixcut_viral_confirmations WHERE batchId=?').get(batchB) as { n: number }).n, 1);

  // 已确认的 AI 脚本每行固定 1 份：多出的份数在确认前已经是独立脚本行。
  const settled = readFormulaSettings(db, 'p', batchB);
  assert.equal(settled.viralConfirmed, true, '第二步知道这是 AI 脚本确认来的');
  const baseSettings = { bgm: { mode: 'none' as const, trackIds: [] }, production: defaultFormulaProductionSettings() };
  const selections = settled.scripts.map((script, index) => ({ key: script.key, copies: index === 0 ? 2 : 1 }));
  await assert.rejects(
    () => saveFormulaSettings(db, 'p', batchB, {
      expectedInputRevision: settled.inputRevision, expectedSettingsRevision: 0,
      scriptsSessionId: settled.scriptsSessionId!, settings: { ...baseSettings, selections },
    }),
    /固定 1 份/,
    'AI 脚本不能按同号轮换出多份',
  );
  const fixed = await saveFormulaSettings(db, 'p', batchB, {
    expectedInputRevision: settled.inputRevision, expectedSettingsRevision: 0,
    scriptsSessionId: settled.scriptsSessionId!,
    settings: { ...baseSettings, selections: settled.scripts.map(script => ({ key: script.key, copies: 1 })) },
  });
  assert.equal(fixed.saved!.settings.selections.every(item => item.copies === 1), true);

  // 确认并保存设置后，第二步能真的发起生成：每条成片一份，输出计划数与审表一致。
  const generated = await createFormulaGenerationRequest(db, 'p', batchB, {
    requestKey: 'after-confirm', expectedInputRevision: fixed.inputRevision, settingsId: fixed.saved!.id,
  });
  assert.equal(generated.outputs.length, plannedCount, '确认后第二步能生成这批 AI 脚本');
  assert.deepEqual(generated.outputs.map(item => item.copyIndex), Array.from({ length: plannedCount }, () => 1),
    '每行固定 1 份');

  // ---------- C. 确认 A → 开新修订确认 B → 生成用 B；A 的成片和确认记录不被改写 ----------
  const batchR = createBatchProduction(db, 'p', '修订版本隔离', undefined, { planningMode: 'formula' });
  await seedBatch(batchR);
  addScripts(batchR, 'run-r');
  await scheduleViralReview(db, 'p', batchR, { model: makeRankingModel() as never });
  const confirmedA = await confirmViralScripts(db, 'p', batchR);
  assert.equal(confirmedA.created, true);
  const sessionA = confirmedA.confirmation.sessionId;
  const aRow = readFormulaInputs(db, 'p', batchR).scripts!.rows[0] as { bodyText: string };
  const aText = aRow.bodyText;
  const previewOf = (sessionId: string) => (db.prepare(
    'SELECT previewJson,state FROM live_mixcut_formula_import_sessions WHERE id=?',
  ).get(sessionId) as { previewJson: string; state: string });
  const aPreviewBefore = previewOf(sessionA);

  const revisedB = await reviseConfirmedViralScripts(db, 'p', batchR);
  const draftSessionId = revisedB.revisionSessionId!;
  const draftInputs = readFormulaInputs(db, 'p', batchR);
  const draftSession = draftInputs.drafts.find(draft => draft.id === draftSessionId)!;
  const draftRow = draftSession.preview.rows.find(row => 'scriptNumber' in row) as {
    key: string; scriptNumber: string; platform: string; codes: readonly string[];
    targetDurationSec: number; formula: string;
  };
  const bText = `${aText}\n（B 版修订）`;
  await editFormulaScriptRow(db, 'p', batchR, draftSessionId, {
    expectedRevision: draftInputs.revision,
    expectedDraftRevision: draftSession.draftRevision,
    key: draftRow.key,
    values: {
      序号: draftRow.scriptNumber,
      平台: draftRow.platform,
      镜头数: String(draftRow.codes.length),
      '预估时长(s)': String(Math.max(1, Math.round(draftRow.targetDurationSec))),
      '画面分镜(逻辑镜号组合)': draftRow.formula,
      脚本文案: bText,
    },
  });
  const beforeConfirmB = readFormulaInputs(db, 'p', batchR);
  const editedDraft = beforeConfirmB.drafts.find(draft => draft.id === draftSessionId)!;
  confirmFormulaImportSession(db, 'p', batchR, draftSessionId, {
    expectedRevision: beforeConfirmB.revision, expectedDraftRevision: editedDraft.draftRevision, excludedKeys: [],
  });

  const viewR = readViralReviewView(db, 'p', batchR);
  assert.equal(viewR.state, 'confirmed', '修订确认后审表仍是已确认');
  assert.equal(viewR.confirmation?.sessionId, draftSessionId, '确认视图指向当前下游的 B，不再是旧的 A');
  const confirmRows = db.prepare('SELECT scriptsSessionId FROM live_mixcut_viral_confirmations WHERE batchId=?')
    .all(batchR) as Array<{ scriptsSessionId: string }>;
  assert.deepEqual(confirmRows.map(row => row.scriptsSessionId), [sessionA], 'A 的确认记录原样保留，不被改写');
  assert.equal(previewOf(sessionA).previewJson, aPreviewBefore.previewJson, 'A 的确认稿不被回写');
  assert.equal(previewOf(sessionA).state, 'confirmed', 'A 仍是已确认版本，可继续查看');
  assert.equal(readFormulaSettings(db, 'p', batchR).viralConfirmed, true, 'B 仍被认作 AI 脚本确认来的');
  const bRows = readFormulaInputs(db, 'p', batchR).scripts!.rows;
  assert(bRows.every(row => 'origin' in row && row.origin === 'ai_script'), '修订编辑后仍逐行保留 AI 来源');
  assert(bRows.every(row => 'requiresLineMatching' in row && row.requiresLineMatching === true));
  assert(bRows.every(row => 'title' in row && row.title === '标题'), '修订编辑后仍保留独立标题');
  assert.equal(viewR.importedBaseline, null, 'B 是 A 的修订，不当外部基线');
  assert.equal(viewR.warnings.length, 0);

  const confirmedAgain = await confirmViralScripts(db, 'p', batchR);
  assert.equal(confirmedAgain.created, false);
  assert.equal(confirmedAgain.confirmation.sessionId, draftSessionId, '幂等确认也返回当前下游的 B');

  // 生成快照读当前已确认的 B，不读 A 的旧稿。
  const settingsR = readFormulaSettings(db, 'p', batchR);
  const baseSettingsR = { bgm: { mode: 'none' as const, trackIds: [] }, production: defaultFormulaProductionSettings() };
  const savedR = await saveFormulaSettings(db, 'p', batchR, {
    expectedInputRevision: settingsR.inputRevision, expectedSettingsRevision: 0,
    scriptsSessionId: settingsR.scriptsSessionId!,
    settings: { ...baseSettingsR, selections: settingsR.scripts.map(script => ({ key: script.key, copies: 1 })) },
  });
  const generatedR = await createFormulaGenerationRequest(db, 'p', batchR, {
    requestKey: 'revision-b-generation', expectedInputRevision: savedR.inputRevision, settingsId: savedR.saved!.id,
  });
  const generatedText = JSON.stringify(generatedR.input);
  assert.equal(generatedR.outputs.length, settingsR.scripts.length);
  assert(generatedText.includes('（B 版修订）'), '生成用当前已确认的 B 版本');
  const frozenScripts = (generatedR.input as { scripts?: Array<{ bodyText: string }> }).scripts ?? [];
  assert.equal(frozenScripts[0]?.bodyText, bText, '生成快照里的第一条脚本文案就是 B 这一版');
  assert(!frozenScripts.some(script => script.bodyText === aText), '生成快照里没有 A 的旧稿');
  assert.equal(previewOf(sessionA).previewJson, aPreviewBefore.previewJson, '生成后 A 的旧确认稿仍不被回写');

  // 另一个批次：B 已确认后不再生成（生成会冻结输入），只验证第二次开修订从 B 继续。
  const batchR2 = createBatchProduction(db, 'p', '修订链再开', undefined, { planningMode: 'formula' });
  await seedBatch(batchR2);
  addScripts(batchR2, 'run-r2');
  await scheduleViralReview(db, 'p', batchR2, { model: makeRankingModel() as never });
  const confirmedR2 = await confirmViralScripts(db, 'p', batchR2);
  const revisedR2 = await reviseConfirmedViralScripts(db, 'p', batchR2);
  const r2DraftInputs = readFormulaInputs(db, 'p', batchR2);
  const r2Draft = r2DraftInputs.drafts.find(draft => draft.id === revisedR2.revisionSessionId)!;
  confirmFormulaImportSession(db, 'p', batchR2, r2Draft.id, {
    expectedRevision: r2DraftInputs.revision, expectedDraftRevision: r2Draft.draftRevision, excludedKeys: [],
  });
  assert.equal(readViralReviewView(db, 'p', batchR2).confirmation?.sessionId, r2Draft.id,
    '确认 B 后显示当前下游版本');
  const second = await reviseConfirmedViralScripts(db, 'p', batchR2);
  assert.ok(second.revisionSessionId, '第二次开修订不再报冲突');
  const secondDraft = previewOf(second.revisionSessionId!);
  assert.equal((JSON.parse(secondDraft.previewJson) as { revisionOf?: string }).revisionOf, r2Draft.id,
    '第二次修订从 B 继续，不从旧的 A 开');
  assert.notEqual(second.revisionSessionId, revisedR2.revisionSessionId);
  assert.equal(confirmedR2.created, true, '第二批次第一次确认也正常生成导入');

  console.log('viral-review-confirm: 审表字段、基线并列、未确认拦截、六列一致、幂等、AI 脚本固定 1 份、确认后生成通过');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
