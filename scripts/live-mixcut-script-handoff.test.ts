import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';
import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';

/**
 * 票 10：默认素材池接通写文案与配镜。
 *
 * 真 SQLite、真 FFmpeg 媒体、可控画面/原声结果和假文本模型。覆盖整池候选、
 * M 编号公式、计划台词/实际原声、平台限制、用途不锁位置、冻结资料及旧入口。
 */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-mixcut-script-handoff-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY = 'fake-asr-key';
process.env.CREATIVE_STUDIO_VOLC_ASR_URL = 'https://asr-fixture.invalid/transcribe';
delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;
delete process.env.FINAL_EDIT_ALIGNMENT_MODEL;

const db = new Database(path.join(root, 'workbench.db'));
const M1_SPEECH = '坐下去就不想起来';
const VO2_PLANNED = '到手就知道值不值。';
const VO2_SPOKEN = '到手就知道值不值';

function normalized(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
}

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','脚本交接');");

  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding, getFormulaMaterialIndex } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { readFormulaMaterialNotes, organizeFormulaMaterialNotes } = await import('../lib/live-mixcut/formula/material-notes.ts');
  const { saveFormulaMaterialAnalysis } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { saveFormulaSourceSpeechCache } = await import('../lib/live-mixcut/formula/speech-cache.ts');
  const { captureFormulaSpeechService } = await import('../lib/live-mixcut/formula/speech-provider.ts');
  const { saveFormulaMaterialFolders } = await import('../lib/live-mixcut/formula/material-folder-store.ts');
  const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
  const { queryFormulaMaterialFolders } = await import('../lib/live-mixcut/formula/material-folder-query.ts');
  const { readViralMaterialCatalog } = await import('../lib/live-mixcut/viral/material-catalog.ts');
  const { selectFormulaScript } = await import('../lib/live-mixcut/formula/script-selection.ts');
  const { startViralWriteRun, readViralWriteOverview } = await import('../lib/live-mixcut/viral/copy-run.ts');
  const { scheduleViralReview } = await import('../lib/live-mixcut/viral/schedule.ts');
  const { rerankViralCopy } = await import('../lib/live-mixcut/viral/review-edit.ts');
  const { readViralReviewView, readViralReadyScripts } = await import('../lib/live-mixcut/viral/review.ts');
  const { confirmViralScripts } = await import('../lib/live-mixcut/viral/confirm.ts');
  const { readFormulaInputs } = await import('../lib/live-mixcut/formula/import-store.ts');
  const { importViralTemplateLibrary } = await import('../lib/live-mixcut/viral/templates.ts');
  const { VIDEO_ACTION_ANALYSIS_METHOD: method } = await import('../lib/media-core/adapters/video-analysis.ts');

  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  assert.equal((await checkBatchProductionReadiness(options)).available, true);

  const batch = createBatchProduction(db, 'p', '脚本交接', undefined, { planningMode: 'formula' });
  let shotIndex = 0;
  let colorSeed = 0x102030;
  async function video(name: string, withAudio = false) {
    shotIndex += 1;
    colorSeed = (colorSeed + 0x1d47) & 0xffffff;
    const file = path.join(root, `${name}-${shotIndex}.mp4`);
    const color = `0x${colorSeed.toString(16).padStart(6, '0')}`;
    await runFfmpeg(withAudio
      ? ['-f', 'lavfi', '-i', `color=${color}:s=64x64:r=24:d=2`, '-f', 'lavfi',
        '-i', 'sine=frequency=440:duration=2', '-c:a', 'aac', '-c:v', 'libx264',
        '-pix_fmt', 'yuv420p', '-shortest', '-y', file]
      : ['-f', 'lavfi', '-i', `color=${color}:s=64x64:r=24:d=2`,
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
    return registerManagedCopy(db, 'p', { sourcePath: file });
  }

  const rawAsset = await video('IMG_20261113_123456', true);
  const m1 = registerFormulaAssetBinding(db, 'p', batch, {
    assetId: rawAsset,
    sourcePath: '手机/IMG_20261113_123456.mp4',
    assignDefaultCode: true,
  });
  const g1Alias = registerFormulaAssetBinding(db, 'p', batch, {
    assetId: rawAsset,
    sourcePath: '备份/G1_钩子镜头_悬念-承重_全平台_单人出镜.mp4',
  });
  assert.equal(m1.logicalCode, 'M1', '原文件名获得稳定软件编号');
  assert.equal(g1Alias.logicalCode, 'G1', '旧别名保留，但不作为主编号');

  const p1Asset = await video('p1');
  const p1 = registerFormulaAssetBinding(db, 'p', batch, {
    assetId: p1Asset,
    sourcePath: '素材/P1_产品展示_整体外观_全平台_无人出镜_沙发全景.mp4',
  });
  const p3Asset = await video('p3');
  const p3 = registerFormulaAssetBinding(db, 'p', batch, {
    assetId: p3Asset,
    sourcePath: '素材/P3_产品卖点展示_细节-扶手_全平台_无人出镜_扶手特写.mp4',
  });
  const p4Asset = await video('p4');
  const p4 = registerFormulaAssetBinding(db, 'p', batch, {
    assetId: p4Asset,
    sourcePath: '素材/P4_产品卖点展示_细节-坐感_全平台_无人出镜_坐感特写.mp4',
  });
  const g2Asset = await video('g2');
  const g2 = registerFormulaAssetBinding(db, 'p', batch, {
    assetId: g2Asset,
    sourcePath: '素材/G2_钩子镜头_悬念-抗造_小红书_单人出镜.mp4',
  });
  const vo2Asset = await video('vo2', true);
  const vo2 = registerFormulaAssetBinding(db, 'p', batch, {
    assetId: vo2Asset,
    sourcePath: `素材/VO2_通用口播话术_口播-真人_全平台_单人出镜_“${VO2_PLANNED}”.mp4`,
  });

  const speechService = captureFormulaSpeechService();
  assert.equal(speechService.configured, true);
  saveFormulaSourceSpeechCache(db, 'p', {
    contentFingerprint: m1.contentFingerprint,
    serviceIdentityJson: JSON.stringify(speechService.identity),
    result: {
      algorithmVersion: 'formula-source-speech/1', executionReady: false, assetId: rawAsset,
      contentFingerprint: m1.contentFingerprint, status: 'transcribed', sourceId: 'fixture-m1',
      mediaDurationUs: 2_000_000, reviewStatus: 'pending', text: `三二一开始。${M1_SPEECH}。OK.`,
      words: [
        { text: '三二一开始', startUs: 0, endUs: 300_000 },
        { text: '坐下去', startUs: 400_000, endUs: 800_000 },
        { text: '就不想起来', startUs: 800_000, endUs: 1_400_000 },
        { text: 'OK', startUs: 1_700_000, endUs: 1_800_000 },
      ],
      audioStreamIndex: 0, transcriptionIdentity: null,
    },
  });
  saveFormulaSourceSpeechCache(db, 'p', {
    contentFingerprint: vo2.contentFingerprint,
    serviceIdentityJson: JSON.stringify(speechService.identity),
    result: {
      algorithmVersion: 'formula-source-speech/1', executionReady: false, assetId: vo2Asset,
      contentFingerprint: vo2.contentFingerprint, status: 'transcribed', sourceId: 'fixture-vo2',
      mediaDurationUs: 2_000_000, reviewStatus: 'pending', text: `三二一开始。${VO2_SPOKEN}。OK.`,
      words: [
        { text: '三二一开始', startUs: 0, endUs: 300_000 },
        { text: '到手就知道', startUs: 400_000, endUs: 900_000 },
        { text: '值不值', startUs: 900_000, endUs: 1_300_000 },
        { text: 'OK', startUs: 1_700_000, endUs: 1_800_000 },
      ],
      audioStreamIndex: 0, transcriptionIdentity: null,
    },
  });

  const vision = {
    id: 'fixture-vision', name: '可控画面', model: 'fixture-vision/1',
    analyze: async ({ sourceName }: { sourceName?: string | null }) => ({
      method, durationUs: 2_000_000,
      summary: sourceName?.includes('P3') ? '扶手细节，手指划过皮面'
        : sourceName?.includes('G2') ? '沙发承重演示'
          : '沙发整体和坐感展示',
      sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [300_000],
      usableRanges: [{ startUs: 200_000, endUs: 1_800_000, qualityScore: 0.9 }],
      scenes: [{ startUs: 0, endUs: 2_000_000, description: '产品展示', labels: [], qualityScore: 0.9 }],
      speechObservation: sourceName?.includes('IMG_20261113_123456')
        ? { onCamera: 'yes' as const, reason: '人物对镜头说话' }
        : { onCamera: 'no' as const, reason: '产品展示，无对镜口播' },
      folders: [],
    }),
  };
  const notes = readFormulaMaterialNotes(db, 'p', batch);
  await organizeFormulaMaterialNotes(db, 'p', batch, {
    expectedRevision: notes.revision,
    bindingIds: [m1.id, p1.id, p3.id, p4.id, g2.id, vo2.id],
  }, vision);

  const initialView = readFormulaMaterialView(db, 'p', batch);
  const folderRevision = (assetId: string) =>
    initialView.items.find(item => item.assetId === assetId)!.foldersRevision;
  saveFormulaMaterialFolders(db, 'p', batch, {
    assetId: rawAsset, folders: ['hook_opening', 'selling_process'], expectedRevision: folderRevision(rawAsset),
  });
  saveFormulaMaterialFolders(db, 'p', batch, {
    assetId: p1Asset, folders: ['selling_process'], expectedRevision: folderRevision(p1Asset),
  });
  saveFormulaMaterialFolders(db, 'p', batch, {
    assetId: p3Asset, folders: ['promo_ending', 'selling_process'], expectedRevision: folderRevision(p3Asset),
  });
  saveFormulaMaterialFolders(db, 'p', batch, {
    assetId: g2Asset, folders: ['hook_opening'], expectedRevision: folderRevision(g2Asset),
  });

  // 整个素材池：文件夹、搜索和多选只是浏览状态，不能缩小脚本候选。
  const hookSearch = queryFormulaMaterialFolders(db, 'p', batch, { folder: 'hook_opening', query: 'G2' });
  assert.equal(hookSearch.total, 1);
  const catalog = readViralMaterialCatalog(db, 'p', batch);
  assert.deepEqual(catalog.items.map(item => item.logicalCode).sort(),
    ['G2', 'M1', 'P1', 'P3', 'P4', 'VO2']);
  assert.equal(catalog.items.find(item => item.logicalCode === 'M1')?.fileName, 'IMG_20261113_123456.mp4');
  const m1Item = catalog.items.find(item => item.logicalCode === 'M1')!;
  assert.deepEqual(m1Item.sourceCodes, ['G1', 'M1'], '多个旧路径/别名只保留一条候选');
  assert.deepEqual(m1Item.folders, ['hook_opening', 'selling_process'], '多用途不拆成多个候选');
  assert.equal(m1Item.voiceReference?.source, 'source_speech');
  assert.equal(m1Item.voiceReference?.text, M1_SPEECH);
  assert.equal('assetId' in m1Item.voiceReference!, false, '对外的引用保留在素材条目上');
  const vo2Item = catalog.items.find(item => item.logicalCode === 'VO2')!;
  assert.equal(vo2Item.voiceReference?.source, 'planned_line');
  assert.equal(vo2Item.voiceReference?.text, VO2_PLANNED);
  assert.equal(vo2Item.voiceReference?.actualText, VO2_SPOKEN);
  assert.deepEqual(catalog.items.find(item => item.logicalCode === 'G2')?.platforms, ['小红书']);
  assert.deepEqual(catalog.items.filter(item => !item.voiceOver).map(item => item.logicalCode).sort(),
    ['G2', 'P1', 'P3', 'P4'], '用途与未分类不影响画面候选');
  const p4Item = catalog.items.find(item => item.logicalCode === 'P4')!;
  assert.equal(p4Item.folders?.length ?? 0, 0);

  // 平台约束真实进入配镜清单。
  const taobaoCatalog = readViralMaterialCatalog(db, 'p', batch, { platform: '淘宝信息流' });
  assert.equal(taobaoCatalog.items.some(item => item.logicalCode === 'G2'), false);
  const xhsCatalog = readViralMaterialCatalog(db, 'p', batch, { platform: '小红书' });
  assert.equal(xhsCatalog.items.some(item => item.logicalCode === 'G2'), true);

  // 卖点库和模板库；模板只用于真实写脚本。
  const now = new Date().toISOString();
  const libraryId = 'handoff-lib';
  db.prepare(`INSERT INTO live_mixcut_viral_selling_point_libraries
    (id,projectId,revision,sourceFingerprint,modelJson,status,reportJson,createdAt)
    VALUES (?,?,1,'fp','{}','ready',?,?)`).run(libraryId, 'p',
    JSON.stringify({ pages: [{ pageIndex: 0, filename: '详情.jpg', width: 1200, height: 4000, tileCount: 1,
      productName: '云朵沙发', category: '沙发', brand: '' }] }), now);
  const insertPoint = db.prepare(`INSERT INTO live_mixcut_viral_selling_points
    (id,libraryId,ordinal,title,factText,detail,evidence,limitsJson,checked,createdAt)
    VALUES (?,?,?,?,?,?,?,?,1,?)`);
  insertPoint.run('handoff-sp1', libraryId, 0, '半青皮', '采用半青皮，皮面厚 1.2 毫米', '半青皮耐刮', '详情页原文一', '[]', now);
  insertPoint.run('handoff-sp2', libraryId, 1, '高靠背', '靠背高 97 厘米', '靠背 97 厘米', '详情页原文二', '[]', now);
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('模板');
  sheet.addRow(['脚本编号', '类目', '子类目', '模板名称', '标题', '参考文案', '结构拆解', '结构摘要', '模板ID']);
  sheet.addRow(['J1', '沙发', '真皮沙发', '云朵真皮沙发', '客厅不大也能放的真皮沙发',
    '开头先问：你家客厅是不是也不大？\n中间说：挑沙发那阵子，我跑了很多家店。\n结尾给理由：喜欢就早点下手。',
    '钩子>痛点>卖点>逼单', '先问一句再说顾虑', 'tpl-handoff']);
  await importViralTemplateLibrary(db, { bytes: Buffer.from(await book.xlsx.writeBuffer()), filename: '模板.xlsx' });

  function makeTextModel(capture: Array<Record<string, unknown>>) {
    return {
      id: 'fixture-text', name: '假写文案', model: 'fixture-text/1',
      async complete(input: { userPrompt: string }) {
        const payload = JSON.parse(input.userPrompt) as Record<string, unknown>;
        const kind = String(payload.kind ?? '').replace(/^viral_/, '');
        if (kind === 'compare_selling_points_with_materials') {
          return { matches: [{ pointId: 'SP1', materialCodes: ['M1'] }] };
        }
        capture.push({ ...payload, kind });
        if (kind === 'point_filter') return { keep: [1, 2] };
        if (kind === 'template_analysis') {
          return { 说话感觉: '像朋友聊天', 开头词: ['你家'], 句长: '短句', 钩子套路: '先问一句', 结尾方式: '给理由', 禁用词: ['绝了'] };
        }
        if (kind === 'draft') {
          const platform = String(payload.platform ?? '');
          if (!(payload.voiceOverLines as unknown[]).length) {
            return {
              title: '看看沙发皮面', coverTitleParts: { primary: '沙发怎么挑', secondary: '看皮面' },
              note: '用产品全景开场，再配皮面细节。',
              segments: [
                { label: '钩子', text: '想给客厅换沙发？', refs: [] },
                { label: '卖点', text: '看这张沙发的半青皮。', refs: [1] },
                { label: '逼单', text: '点下方链接看看。', refs: [] },
              ],
            };
          }
          const assignedLine = (payload.voiceOverAssignment as { line?: string } | undefined)?.line;
          const hook = assignedLine ?? (platform === '小红书' ? VO2_PLANNED : M1_SPEECH);
          const body = platform === '小红书'
            ? [
              { label: '钩子', text: hook, refs: [] },
              { label: '痛点', text: '我看中的是高靠背，靠背高97厘米。', refs: [2] },
              { label: '卖点', text: '再看客厅里这张沙发，采用半青皮。', refs: [1] },
              { label: '逼单', text: '喜欢的话点左下角看看。', refs: [] },
            ]
            : [
              { label: '钩子', text: hook, refs: [] },
              { label: '痛点', text: '想靠着歇一会，试试这张高靠背。', refs: [2] },
              { label: '卖点', text: '这张沙发采用半青皮，坐上去踏实。', refs: [1] },
              { label: '逼单', text: '点下方链接看看。', refs: [] },
            ];
          return {
            title: `脚本-${platform}`,
            coverTitleParts: { primary: '沙发怎么挑', secondary: '看皮面' },
            note: '',
            buyerQuestion: payload.buyerQuestion,
            ending: { type: 'cta', text: body.at(-1)!.text },
            segments: body.map(segment => ({ ...segment, evidenceRefs: segment.refs, actionRefs: [] })),
          };
        }
        if (kind === 'repair') return payload.currentDraft;
        throw new Error(`没有准备 ${kind} 的假回答`);
      },
    };
  }

  const writeCalls: Array<Record<string, unknown>> = [];
  const write = await startViralWriteRun(db, 'p', batch, {
    planVersion: 'copy-plan/1',
    platformCounts: { 淘宝信息流: 1, 小红书: 1 },
    durations: { 淘宝信息流: 15, 小红书: 15 },
    copies: 1,
    providerId: 'fixture-text',
  }, makeTextModel(writeCalls) as never);
  assert.equal(write.run?.state, 'completed', JSON.stringify(write.run?.errors));
  assert.equal(write.run?.frozen?.planVersion, 'copy-plan/1');
  assert.equal(write.scripts.length, 2);
  const draftCalls = writeCalls.filter(item => item.kind === 'draft');
  const taobaoDraft = draftCalls.find(item => item.platform === '淘宝信息流')!;
  const xhsDraft = draftCalls.find(item => item.platform === '小红书')!;
  const voiceLines = (payload: Record<string, unknown>) =>
    payload.voiceOverLines as Array<{ logicalCode: string; lineSource: string; line: string; actualText: string }>;
  // 口播名额预分配后，每条只拿自己分到的那一句（同一条全平台原声在两个平台各用 1 次）。
  assert.deepEqual(voiceLines(taobaoDraft).map(item => [item.logicalCode, item.lineSource, item.line]),
    [['M1', 'source_speech', M1_SPEECH]]);
  assert.deepEqual(voiceLines(xhsDraft).map(item => item.logicalCode), ['M1']);
  const draftMaterials = (payload: Record<string, unknown>) =>
    (payload.materialGroups as Array<{ items: Array<{ code: string }> }>).flatMap(group => group.items);
  assert.equal(draftMaterials(taobaoDraft).some(item => item.code === 'G2'), false,
    '淘宝写文案的素材清单不包含只标小红书的素材');

  const frozenView = readViralWriteOverview(db, 'p', batch).run!;
  assert.equal(frozenView.frozen?.materialSnapshotVersion, 'viral-material-snapshot/2');
  assert.equal(frozenView.frozen?.materialSnapshotCount, 6);
  const frozenRow = db.prepare('SELECT frozenJson FROM live_mixcut_viral_write_runs WHERE id=?')
    .get(write.run!.id) as { frozenJson: string };
  const frozen = JSON.parse(frozenRow.frozenJson) as {
    structureVersion: string;
    materialSnapshot: { structureVersion: string; items: Array<{ logicalCode: string; folders: string[] }>;
      speechReferences: Array<{ assetId: string; logicalCode: string; source: string; text: string }> };
  };
  assert.equal(frozen.structureVersion, 'viral-write-frozen/3');
  assert.deepEqual(frozen.materialSnapshot.items.find(item => item.logicalCode === 'P1')?.folders, ['selling_process']);
  assert.deepEqual(frozen.materialSnapshot.speechReferences.map(item => [item.logicalCode, item.source])
    .sort(), [['M1', 'source_speech'], ['VO2', 'planned_line']]);

  // 冻结后改资料、加新素材：初次配镜仍只读写脚本启动时的快照。
  const p1Revision = readFormulaMaterialView(db, 'p', batch).items.find(item => item.assetId === p1Asset)!.foldersRevision;
  saveFormulaMaterialFolders(db, 'p', batch, {
    assetId: p1Asset, folders: ['promo_ending'], expectedRevision: p1Revision,
  });
  const lateRawAsset = await video('IMG_20261113_130000');
  const lateRaw = registerFormulaAssetBinding(db, 'p', batch, {
    assetId: lateRawAsset, sourcePath: '手机/IMG_20261113_130000.mp4', assignDefaultCode: true,
  });
  assert.equal(lateRaw.logicalCode, 'M2');
  saveFormulaMaterialAnalysis(db, 'p', {
    contentFingerprint: lateRaw.contentFingerprint,
    analysis: {
      method, durationUs: 2_000_000, summary: '新导入的扶手细节', sellingPoints: [], semanticTags: [],
      qualityIssues: [], coverFrameTimesUs: [300_000],
      usableRanges: [{ startUs: 200_000, endUs: 1_800_000, qualityScore: 0.9 }],
      scenes: [{ startUs: 0, endUs: 2_000_000, description: '新导入的扶手细节', labels: [], qualityScore: 0.9 }],
    },
    provider: { id: 'fixture-vision', name: '可控画面', model: 'fixture-vision/1' },
  });
  assert.equal(readViralMaterialCatalog(db, 'p', batch).items.some(item => item.logicalCode === 'M2'), true,
    '新素材遵循同一整池规则');

  const rankingCalls: Array<Record<string, unknown>> = [];
  function makeRankingModel() {
    return {
      id: 'fixture-ranking', name: '假配镜', model: 'fixture-ranking/1',
      async complete(input: { userPrompt: string }) {
        const payload = JSON.parse(input.userPrompt) as {
          platform: string;
          lines: Array<{ lineIndex: number; text: string }>;
          materials: Array<{ code: string; folders: string[] }>;
          voiceLines: Array<{ text: string }>;
        };
        rankingCalls.push(payload as unknown as Record<string, unknown>);
        const lines = payload.lines.map(line => {
          const voiceIndex = payload.voiceLines.findIndex(item => normalized(item.text) === normalized(line.text));
          if (voiceIndex >= 0) return { lineIndex: line.lineIndex, candidates: [], voiceOverIndex: voiceIndex };
          if (line.text.includes('半青皮')) {
            return { lineIndex: line.lineIndex, voiceOverIndex: null,
              candidates: payload.platform === '小红书'
                ? [{ code: 'G2', score: 10 }, { code: 'P3', score: 5 }]
                : [{ code: 'P3', score: 10 }, { code: 'P1', score: 5 }] };
          }
          if (line.text.includes('点下方链接')) {
            return { lineIndex: line.lineIndex, voiceOverIndex: null,
              candidates: [{ code: 'P1', score: 9 }, { code: 'P3', score: 4 }] };
          }
          return { lineIndex: line.lineIndex, voiceOverIndex: null,
            candidates: [{ code: 'P1', score: 8 }, { code: 'P3', score: 6 }] };
        });
        return { lines };
      },
    };
  }

  const scheduled = await scheduleViralReview(db, 'p', batch, { model: makeRankingModel() as never });
  assert.equal(scheduled.state, 'scheduled');
  assert.equal(rankingCalls.length, 2);
  const taobaoRanking = rankingCalls.find(item => item.platform === '淘宝信息流')!;
  const taobaoRankCodes = (taobaoRanking.materials as Array<{ code: string }>).map(item => item.code);
  assert.equal(taobaoRankCodes.includes('G2'), false, '淘宝不用只标小红书的素材');
  assert.deepEqual((taobaoRanking.materials as Array<{ code: string; folders: string[] }>)
    .find(item => item.code === 'P1')?.folders, ['selling_process'], '初次配镜读冻结用途');
  assert.equal(taobaoRankCodes.includes('M2'), false, '冻结后新导入的素材不进入本次配镜');

  const taobaoFilm = scheduled.films.find(film => film.platform === '淘宝信息流' && film.status === 'planned')!;
  const xhsFilm = scheduled.films.find(film => film.platform === '小红书' && film.status === 'planned')!;
  assert.equal(taobaoFilm.slots[0]?.code, 'M1', '实际原声路径输出 M 编号公式');
  assert.equal(taobaoFilm.formula.split(' ')[0], 'M1');
  assert.equal(xhsFilm.slots[0]?.code, 'M1', '同一条全平台原声在小红书也按预分配使用 M 编号');
  assert.equal(xhsFilm.formula.split(' ')[0], 'M1');
  assert.equal(new Set(taobaoFilm.slots.map(slot => slot.code)).size, taobaoFilm.slots.length,
    '多个别名/多用途不导致同素材重复进公式');
  assert.equal(taobaoFilm.slots[2]?.code, 'P3', '促销结尾用途的素材可以出现在中间镜头');
  assert.equal(xhsFilm.slots.some(slot => slot.code === 'G2'), true, '小红书公式使用只标小红书的素材');

  // 显式重新配镜读当前资料：新素材与新用途进入提示词。
  rankingCalls.length = 0;
  await rerankViralCopy(db, 'p', batch, { copyIndex: 1, model: makeRankingModel() as never });
  assert.equal(rankingCalls.length, 1);
  const rerank = rankingCalls[0]!;
  const rerankCodes = (rerank.materials as Array<{ code: string }>).map(item => item.code);
  assert.equal(rerankCodes.includes('M2'), true, '显式重新配镜使用新导入素材');
  assert.deepEqual((rerank.materials as Array<{ code: string; folders: string[] }>)
    .find(item => item.code === 'P1')?.folders, ['promo_ending'], '显式重新配镜使用最新用途');

  // 审脚本表和已有确认入口：真实脚本和编号公式已落库。
  const view = readViralReviewView(db, 'p', batch);
  assert.equal(view.state, 'scheduled');
  const stored = readViralReadyScripts(db, 'p', batch);
  assert(stored.rows.every(row => row.arrangement), '每行配镜结果落库');
  assert(stored.rows.some(row => row.arrangement?.film?.formula.split(' ')[0] === 'M1'));
  const confirmed = await confirmViralScripts(db, 'p', batch);
  assert.equal(confirmed.created, true);
  assert.equal(confirmed.view.state, 'confirmed');
  const confirmedInputs = readFormulaInputs(db, 'p', batch);
  const confirmedRows = confirmedInputs.scripts?.rows ?? [];
  assert.equal(confirmedRows.length > 0, true);
  assert(confirmedRows.some(row => 'originalFormula' in row && String(row.originalFormula).split(' ')[0] === 'M1'));
  const beforeChange = JSON.stringify(confirmedRows);
  const m2Item = readFormulaMaterialView(db, 'p', batch).items.find(item => item.assetId === lateRawAsset)!;
  saveFormulaMaterialFolders(db, 'p', batch, {
    assetId: lateRawAsset, folders: ['hook_opening'], expectedRevision: m2Item.foldersRevision,
  });
  assert.equal(JSON.stringify(readFormulaInputs(db, 'p', batch).scripts?.rows ?? []), beforeChange,
    '已确认脚本的编号公式和文案不被后续资料修改改写');

  // 真正启动前仍检查空池、画面分析和平台素材；可用画面不需要搭配口播。
  const writeInput = {
    platformCounts: { 淘宝信息流: 1 },
    durations: { 淘宝信息流: 15 },
    copies: 1,
    providerId: 'fixture-text',
  };
  const emptyBatch = createBatchProduction(db, 'p', '空素材', undefined, { planningMode: 'formula' });
  await assert.rejects(
    () => startViralWriteRun(db, 'p', emptyBatch, writeInput, makeTextModel([]) as never),
    /当前素材池还没有可用素材/,
  );

  const missingAnalysisBatch = createBatchProduction(db, 'p', '缺画面分析', undefined, { planningMode: 'formula' });
  const unanalysedAsset = await video('G9');
  registerFormulaAssetBinding(db, 'p', missingAnalysisBatch, {
    assetId: unanalysedAsset,
    sourcePath: '素材/G9_钩子镜头_悬念-对比_全平台_单人出镜_未分析.mp4',
  });
  await assert.rejects(
    () => startViralWriteRun(db, 'p', missingAnalysisBatch, writeInput, makeTextModel([]) as never),
    /缺画面分析.*分析素材/,
  );

  const wrongPlatformBatch = createBatchProduction(db, 'p', '平台不符', undefined, { planningMode: 'formula' });
  const xhsOnlyAsset = await video('G2-only');
  const xhsOnly = registerFormulaAssetBinding(db, 'p', wrongPlatformBatch, {
    assetId: xhsOnlyAsset,
    sourcePath: '素材/G2_钩子镜头_悬念-抗造_小红书_单人出镜.mp4',
  });
  saveFormulaMaterialAnalysis(db, 'p', {
    contentFingerprint: xhsOnly.contentFingerprint,
    analysis: {
      method, durationUs: 2_000_000, summary: '小红书承重演示', sellingPoints: [], semanticTags: [],
      qualityIssues: [], coverFrameTimesUs: [300_000],
      usableRanges: [{ startUs: 200_000, endUs: 1_800_000, qualityScore: 0.9 }],
      scenes: [{ startUs: 0, endUs: 2_000_000, description: '小红书承重演示', labels: [], qualityScore: 0.9 }],
    },
    provider: { id: 'fixture-vision', name: '可控画面', model: 'fixture-vision/1' },
  });
  await assert.rejects(
    () => startViralWriteRun(db, 'p', wrongPlatformBatch, writeInput, makeTextModel([]) as never),
    /「淘宝信息流」没有可用素材/,
  );

  const noVoiceBatch = createBatchProduction(db, 'p', '纯配音', undefined, { planningMode: 'formula' });
  const visualOnlyAsset = await video('P9');
  const visualOnly = registerFormulaAssetBinding(db, 'p', noVoiceBatch, {
    assetId: visualOnlyAsset,
    sourcePath: '素材/P9_产品展示_整体外观_全平台_无人出镜_沙发全景.mp4',
  });
  saveFormulaMaterialAnalysis(db, 'p', {
    contentFingerprint: visualOnly.contentFingerprint,
    analysis: {
      method, durationUs: 2_000_000, summary: '沙发全景', sellingPoints: [], semanticTags: [],
      qualityIssues: [], coverFrameTimesUs: [300_000],
      usableRanges: [{ startUs: 200_000, endUs: 1_800_000, qualityScore: 0.9 }],
      scenes: [{ startUs: 0, endUs: 2_000_000, description: '沙发全景', labels: [], qualityScore: 0.9 }],
    },
    provider: { id: 'fixture-vision', name: '可控画面', model: 'fixture-vision/1' },
  });
  registerFormulaAssetBinding(db, 'p', noVoiceBatch, { assetId: p1Asset, sourcePath: p1.sourcePath });
  registerFormulaAssetBinding(db, 'p', noVoiceBatch, { assetId: p3Asset, sourcePath: p3.sourcePath });
  const visualCalls: Array<Record<string, unknown>> = [];
  const visualWrite = await startViralWriteRun(db, 'p', noVoiceBatch,
    { ...writeInput, durations: { 淘宝信息流: 5 } }, makeTextModel(visualCalls) as never);
  assert.equal(visualWrite.run?.counts.ready, 1, JSON.stringify(visualWrite.run?.errors));
  assert.equal(visualWrite.run?.frozen?.structureVersion, 'viral-write-frozen/2');
  assert.equal(visualWrite.run?.frozen?.materialSnapshotVersion, 'viral-material-snapshot/1');
  assert.equal(visualWrite.run?.frozen?.promptVersion, 'viral-copy-v8');
  assert.equal(visualWrite.run?.frozen?.planVersion, undefined);
  const visualDrafts = visualCalls.filter(call => call.kind === 'draft');
  assert.equal(visualDrafts.length, 1, '无口播不触发首稿重写');
  assert.equal(visualDrafts[0]?.planVersion, undefined);
  assert.deepEqual(visualDrafts[0]?.voiceOverLines, []);
  assert.match(JSON.stringify(visualDrafts[0]?.rules), /整篇写成纯配音文案/);
  assert.equal(visualCalls.some(call => call.kind === 'vo'), false);
  assert.ok(visualWrite.scripts[0]!.lines.every(line => !line.isVoiceOver && line.voIndex === null));
  const visualReview = await scheduleViralReview(db, 'p', noVoiceBatch, { model: makeRankingModel() as never });
  const visualFilm = visualReview.films.find(film => film.status === 'planned');
  assert.ok(visualFilm, '无口播也能排出编号公式');
  assert.equal(visualFilm.slots.length, 3);
  assert.ok(visualFilm.slots.every(slot => slot.pick !== 'vo'));
  assert.equal((await confirmViralScripts(db, 'p', noVoiceBatch)).created, true);

  // 外来脚本表缺号：保留公式顺序，明确缺号，不用新 M 编号顶替。
  const index = getFormulaMaterialIndex(db, 'p', batch);
  const external = selectFormulaScript({
    scriptNumber: 'EXT-1',
    copyIndex: 1,
    codes: ['X99', 'M1', 'VO2'],
    bindings: index.bindings.map(binding => ({
      assetId: binding.assetId, contentFingerprint: binding.contentFingerprint, fileName: binding.sourceName,
      logicalCode: binding.logicalCode, available: binding.available, excludedReason: binding.excludedReason,
    })),
  });
  assert.deepEqual(external.codes.map(code => code.logicalCode), ['X99', 'M1', 'VO2']);
  assert.equal(external.codes[0]?.missing, true);
  assert.equal(external.codes[1]?.missing, false);
  assert.equal(external.codes[2]?.missing, false);
  assert.deepEqual(external.missingCodes, ['X99']);

  console.log('live-mixcut-script-handoff: 整池候选、M 编号、计划/实际原声、平台、用途、冻结与旧脚本入口通过');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
