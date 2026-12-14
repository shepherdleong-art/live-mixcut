import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

/**
 * 08 配镜：真 SQLite、假文本模型。
 *
 * 覆盖：排序只排平台可用且有画面分析的素材、缓存命中不重复调用、口播行、
 * planner 结果映射回份次、少出份次写明原因、整批报告落库、06 的「题材只在别的平台」提示。
 */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'viral-schedule-'));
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
    index,
    text,
    paragraph: extra.paragraph ?? 'selling_point',
    sellingPointIds: extra.sellingPointIds ?? [],
    isVoiceOver: extra.isVoiceOver ?? false,
    voIndex: extra.voIndex ?? null,
  };
}

function scriptLines(kind: 'vo' | 'selling' | 'single' | 'xiaohongshu' | 'multi') {
  if (kind === 'vo') return [
    line(1, VO_LINE, { paragraph: 'hook', isVoiceOver: true, voIndex: 0 }),
    line(2, '半青皮这个材质，钥匙划一下也不留印子。', { sellingPointIds: ['sp1'] }),
    line(3, '喜欢就点下方链接。', { paragraph: 'cta' }),
  ];
  if (kind === 'selling') return [
    line(1, '挑沙发先看皮面。', { paragraph: 'hook' }),
    line(2, '半青皮这个材质，钥匙划一下也不留印子。', { sellingPointIds: ['sp1'] }),
    line(3, '喜欢就点下方链接。', { paragraph: 'cta' }),
  ];
  if (kind === 'single') return [line(1, '半青皮细节', { sellingPointIds: ['sp1'] })];
  if (kind === 'multi') return [line(1, '扶手细节看一下。', { sellingPointIds: ['sp1'] })];
  return [
    line(1, '养猫家庭挑沙发看这里。', { paragraph: 'hook' }),
    line(2, '半青皮这个材质，钥匙划一下也不留印子。', { sellingPointIds: ['sp1'] }),
    line(3, '喜欢就点下方链接。', { paragraph: 'cta' }),
  ];
}

/** 假配镜模型：记录收到的提示词，按平台和文案返回排序。 */
function makeRankingModel() {
  type RankingPayload = { platform: string; lines: Array<{ lineIndex: number; text: string }>;
    materials: Array<{ code: string }> };
  const calls: RankingPayload[] = [];
  const model = {
    id: 'fake-ranking', name: '假配镜模型', model: 'fake-ranking/1',
    async complete(input: { systemPrompt: string; userPrompt: string }) {
      const payload = JSON.parse(input.userPrompt) as RankingPayload;
      calls.push(payload);
      const lines = (payload.lines as Array<{ lineIndex: number; text: string }>).map(item => {
        if (item.text === VO_LINE) return { lineIndex: item.lineIndex, candidates: [], voiceOverIndex: 0 };
        // 这条专门用来测「题材只在别的平台」：AI 排不出本平台能用的镜头。
        if (payload.platform === '淘宝信息流' && item.text === '半青皮细节') {
          return { lineIndex: item.lineIndex, candidates: [], voiceOverIndex: null };
        }
        if (item.text.includes('半青皮')) {
          const code = payload.platform === '小红书' ? 'G2' : 'G1';
          return { lineIndex: item.lineIndex, candidates: [{ code, score: 8 }], voiceOverIndex: null };
        }
        if (item.text.includes('点下方链接')) {
          return { lineIndex: item.lineIndex, candidates: [{ code: 'P1', score: 7 }, { code: 'P2', score: 6 }], voiceOverIndex: null };
        }
        return { lineIndex: item.lineIndex, candidates: [{ code: 'P2', score: 6 }, { code: 'P3', score: 5 }, { code: 'P4', score: 5 }], voiceOverIndex: null };
      });
      return { lines };
    },
  };
  return { model, calls };
}

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','配镜');");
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
  const { readViralMaterialCatalog } = await import('../lib/live-mixcut/viral/material-catalog.ts');
  const { readViralReviewView, readViralReadyScripts } = await import('../lib/live-mixcut/viral/review.ts');
  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  const batch = createBatchProduction(db, 'p', '配镜', undefined, { planningMode: 'formula' });

  let shotIndex = 0;
  let colorSeed = 0x204020;
  const bind = async (sourcePath: string) => {
    const file = path.join(root, `shot-${shotIndex++}.mp4`);
    colorSeed = (colorSeed + 0x1d47) & 0xffffff;
    await runFfmpeg(['-f', 'lavfi', '-i', `color=0x${colorSeed.toString(16).padStart(6, '0')}:s=64x64:r=24:d=1`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
    const assetId = await registerManagedCopy(db, 'p', { sourcePath: file });
    return registerFormulaAssetBinding(db, 'p', batch, { assetId, sourcePath });
  };
  const g1 = await bind('素材/G1_钩子镜头_悬念-抗造_全平台_单人出镜_猫爪划皮面.mp4');
  const g2 = await bind('素材/G2_产品卖点展示_材质-牛皮_小红书_无人出镜_半青皮细节.mp4');
  const p1 = await bind('素材/P1_产品展示_整体外观_全平台_无人出镜_沙发全景.mp4');
  const p2 = await bind('素材/P2_人物使用-体验_场景-客厅_全平台_单人出镜_全景体验.mp4');
  const p3 = await bind('素材/P3_产品卖点展示_细节-扶手_全平台_无人出镜_扶手特写.mp4');
  const p4 = await bind('素材/P4_产品卖点展示_细节-坐感_全平台_无人出镜_坐感特写.mp4');
  const p5 = await bind('素材/P5_产品卖点展示_细节-靠背_全平台_无人出镜_靠背特写.mp4');
  const p6 = await bind('素材/P6_产品展示_整体外观_全平台_无人出镜_沙发侧全景.mp4');
  const vo1 = await bind(`素材/VO1_通用口播话术_口播-真人_全平台_单人出镜_“${VO_LINE}”.mp4`);

  // 画面分析（不调模型）和口播原声缓存。
  const notes = readFormulaMaterialNotes(db, 'p', batch);
  const vision = { id: 'fake-vision', name: '假画面', model: 'fake/1', analyze: async ({ sourceName }: { sourceName?: string | null }) => ({
    method, durationUs: 6_000_000, summary: /G1_|P[345]_/.test(sourceName ?? '') ? '沙发皮面纹理特写' : '沙发客厅全景', sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [],
    usableRanges: [{ startUs: 0, endUs: 6_000_000, qualityScore: 0.9 }],
    scenes: [{ startUs: 0, endUs: 6_000_000, description: '画面内容', labels: [], qualityScore: 0.9 }],
    folders: [],
  }) };
  saveFormulaSourceSpeechCache(db, 'p', { contentFingerprint: vo1.contentFingerprint,
    serviceIdentityJson: JSON.stringify(captureFormulaSpeechService().identity),
    result: { algorithmVersion: 'formula-source-speech/1', executionReady: false, assetId: vo1.assetId,
      contentFingerprint: vo1.contentFingerprint, status: 'transcribed', sourceId: 'fixture-source',
      mediaDurationUs: 5_000_000, reviewStatus: 'pending', text: `三二一开始。${VO_LINE}OK.`,
      words: [{ text: '三二一开始', startUs: 0, endUs: 1_200_000 }, { text: '养猫三年', startUs: 1_200_000, endUs: 2_000_000 },
        { text: '我终于敢买真皮沙发了', startUs: 2_000_000, endUs: 3_800_000 }],
      audioStreamIndex: 0, transcriptionIdentity: null } });
  await organizeFormulaMaterialNotes(db, 'p', batch,
    { expectedRevision: notes.revision, bindingIds: [g1.id, g2.id, p1.id, p2.id, p3.id, p4.id, p5.id, p6.id, vo1.id] }, vision);

  // 卖点库：sp1 有镜头（G2 只标了小红书），sp2 高靠背。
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

  // 06 的卖点↔镜头对照：sp1 只有 G2 这个小红书镜头。
  const comparisonModel = {
    id: 'fake-compare', name: '假对照', model: 'fake-compare/1',
    async complete() { return { matches: [{ pointId: 'SP1', materialCodes: ['G2'] }] }; },
  };
  await compareSellingPointsWithMaterials(db, 'p', batch, { libraryId, model: comparisonModel });

  // 直接写一条写脚本运行和几行已写好的 AI 脚本（不重跑 07）。
  const runId = 'run-1';
  const frozen = { voLines: [VO_LINE], copies: 1, points: [], sellingPointLibraryId: libraryId,
    sellingPointRevision: 1, materialRevision: 1, durations: { 淘宝信息流: 15 },
    platformCounts: { 淘宝信息流: 3, 小红书: 1 }, model: { providerId: 'fake-ranking', providerName: '假配镜模型', model: 'fake-ranking/1' },
    promptVersion: 'viral-copy-v1', templateSnapshots: {} };
  db.prepare(`INSERT INTO live_mixcut_viral_write_runs
    (id,projectId,batchId,sellingPointLibraryId,state,phase,settingsJson,frozenJson,templatePlanJson,countsJson,errorsJson,callCount,message,startedAt,updatedAt)
    VALUES (?,?,?,?,'completed','done','{}',?,'[]','{}','[]',0,NULL,?,?)`)
    .run(runId, 'p', batch, libraryId, JSON.stringify(frozen), now, now);
  const insertScript = db.prepare(`INSERT INTO live_mixcut_viral_scripts
    (id,runId,projectId,batchId,templateEntryId,templateSnapshotJson,platform,copyIndex,ordinal,status,
     title,coverTitleJson,bodyText,linesJson,notesJson,callCount,errorMessage,createdAt,updatedAt)
    VALUES (?,?,?,?,NULL,?,?,?,?,'ready','标题','{"primary":"","secondary":""}',?,?,'{}',1,NULL,?,?)`);
  const addCopy = (id: string, platform: string, copyIndex: number, ordinal: number, kind: 'vo' | 'selling' | 'single' | 'xiaohongshu' | 'multi') => {
    const lines = scriptLines(kind);
    insertScript.run(id, runId, 'p', batch, JSON.stringify({ name: '云朵真皮沙发' }), platform, copyIndex, ordinal,
      lines.map(item => item.text).join('\n'), JSON.stringify(lines), now, now);
  };
  addCopy('s1-0', '淘宝信息流', 1, 0, 'vo');
  addCopy('s1-1', '淘宝信息流', 1, 1, 'vo');
  addCopy('s2-0', '淘宝信息流', 2, 0, 'selling');
  addCopy('s3-0', '淘宝信息流', 3, 0, 'single');
  addCopy('s4-0', '小红书', 4, 0, 'xiaohongshu');
  addCopy('s5-0', '淘宝信息流', 5, 0, 'multi');
  addCopy('s5-1', '淘宝信息流', 5, 1, 'multi');

  // ---------- 1. 第一次配镜 ----------
  const ranking = makeRankingModel();
  const result = await scheduleViralReview(db, 'p', batch, { model: ranking.model });
  assert.equal(result.calls, 5, '5 条文案各调一次排序');
  assert.equal(result.cachedScripts, 0);
  assert.equal(result.state, 'scheduled');
  assert.equal(result.readyScriptCount, 7);
  assert.equal(result.readyCopyCount, 5);

  // 排序提示词只给这个平台能用、有画面分析的素材。
  const taobaoCall = ranking.calls.find(call => call.platform === '淘宝信息流' && call.lines.length === 3)!;
  const taobaoCodes = taobaoCall.materials.map(item => item.code);
  assert(taobaoCodes.includes('G1') && taobaoCodes.includes('P1'), '淘宝能用的全平台素材要出现在提示词里');
  assert(!taobaoCodes.includes('G2'), '只标小红书的素材不能出现在淘宝提示词里');
  const xhsCall = ranking.calls.find(call => call.platform === '小红书')!;
  assert(xhsCall.materials.map(item => item.code).includes('G2'), '小红书提示词里有 G2');

  // 每条成片映射回份次：第 1 条两份，只有第一份能排出口播；第二份降级成普通配音行，不再少出。
  const planned = result.films.filter(film => film.status === 'planned');
  assert(planned.length >= 5);
  const skipped = result.films.filter(film => film.status === 'skipped');
  assert.deepEqual(skipped, [], '同平台口播名额用完不再阻断整批生成');
  const platformByCode = new Map(readViralMaterialCatalog(db, 'p', batch).items
    .filter(item => !item.voiceOver).map(item => [item.logicalCode, item.platforms]));
  for (const film of planned) {
    for (const slot of film.slots) {
      assert(slot.code);
      const platforms = platformByCode.get(slot.code) ?? [];
      assert(platforms.length === 0 || platforms.includes(film.platform as never),
        `${film.id} 用了别的平台的镜头`);
    }
  }
  const multi = result.films.filter(film => film.copyIndex === 5 && film.status === 'planned');
  assert.equal(multi.length, 2, '同一文案的 2 份都排出来');
  assert.notEqual(multi[0]!.formula, multi[1]!.formula, '同一文案的几份编号公式不同');
  const voFilm = planned.find(film => film.copyIndex === 1 && film.copy === 1)!;
  assert.equal(voFilm.slots[0]!.kind, 'vo');
  assert.equal(voFilm.slots[0]!.code, 'VO1');
  assert.equal(voFilm.formula.split(' ')[0], 'VO1', '编号公式第一段是口播');

  // 同平台的同一个口播编号只能用 1 次：第 1 条第 2 份降级成普通配音与非口播镜头，并带黄标。
  const degradedVo = planned.find(film => film.copyIndex === 1 && film.copy === 2)!;
  assert.equal(degradedVo.slots[0]!.kind, 'shot', '降级行的槽位是普通镜头');
  assert.ok(!degradedVo.formula.includes('VO1'), '降级后编号公式里不再出现该口播编号');
  assert.ok(degradedVo.slots[0]!.flags.some(flag => flag.level === 'yellow' && flag.kind === 'rule'
    && flag.text.includes('这个平台的口播名额已用完，已改为普通配音与非口播镜头')), '降级要推黄标写明原因');

  // 06 的提示：第 3 条淘宝只有 G2 这个小红书镜头，planner 标黄「只标了别的平台」。
  const blockedFilm = result.films.find(film => film.copyIndex === 3 && film.status === 'planned')!;
  assert(blockedFilm.slots[0]!.flags.some(flag => flag.level === 'yellow' && flag.text.includes('只标了别的平台')),
    '题材只在别的平台要标黄');

  // 报告落库并且和返回值一致。
  assert(result.report);
  assert(result.report.filmCount === planned.length);
  assert(result.report.overlapNotes.some(note => note.includes('不等于平台查重结果')));
  const stored = readViralReadyScripts(db, 'p', batch);
  assert(stored.rows.every(row => row.arrangement), '每行都写回 arrangementJson');
  assert(stored.anchor, '锚点行上有整批报告');
  assert.deepEqual(stored.anchor!.report.filmCount, result.report.filmCount);
  assert.equal(stored.anchor.model?.model, 'fake-ranking/1');

  // ---------- 2. 缓存命中：同样的文案和素材不再调用模型 ----------
  const beforeCacheCount = (db.prepare('SELECT count(*) AS n FROM live_mixcut_viral_rankings').get() as { n: number }).n;
  const second = makeRankingModel();
  const rerun = await scheduleViralReview(db, 'p', batch, { model: second.model });
  assert.equal(second.calls.length, 0, '缓存命中时不调用模型');
  assert.equal(rerun.cachedScripts, 5);
  assert.equal(rerun.calls, 0);
  assert.equal((db.prepare('SELECT count(*) AS n FROM live_mixcut_viral_rankings').get() as { n: number }).n, beforeCacheCount);

  // ---------- 3. 审表视图：字段齐全 ----------
  const view = readViralReviewView(db, 'p', batch);
  assert.equal(view.state, 'scheduled');
  const first = view.films.find(film => film.status === 'planned')!;
  assert(first.templateName);
  assert(first.formula);
  assert(first.estimatedSeconds > 0);
  assert(first.slots.length > 0);
  const slot = first.slots[0]!;
  assert(slot.thumbnailUrl.includes('/api/live-mixcut/assets/'));
  assert(slot.previewUrl.includes('/api/live-mixcut/assets/'));
  assert(slot.description !== undefined);
  assert(slot.group !== undefined);

  console.log('viral-schedule: 平台过滤、口播行、份次映射、少出、06 提示、报告、缓存通过');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
