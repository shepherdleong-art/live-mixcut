// 生产界面 + 公共 API + 本机回环假模型；SQLite、视频、迁移都是真的。
// 先 npm run build，再 node scripts/viral-review-edit.playwright.test.mjs。
// 覆盖审稿中打开、取消、保存、刷新回读和进入生成设置，不触发配镜或真实模型。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import { packagedChromium, stopTestServer } from './live-mixcut-playwright-runtime.mjs';

const buildRoot = path.resolve(process.env.LIVE_MIXCUT_TEST_BUILD_ROOT || '.');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'viral-review-edit-ui-'));
const evidence = path.resolve(process.env.VIRAL_REVIEW_EDIT_EVIDENCE || 'outputs/verification/09-viral-review-edit');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png']) fs.rmSync(path.join(evidence, name), { force: true });

process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY = 'fake-asr-key';
process.env.CREATIVE_STUDIO_VOLC_ASR_URL = 'https://asr-fixture.invalid/transcribe';

const VO_LINE = '养猫三年，我终于敢买真皮沙发了。';
const VO2_LINE = '预算想买真皮沙发的，机会来了。';
const REF_TEXT = '开头先问：你家客厅是不是也不大？中间说挑沙发跑了很多家店。结尾给理由：喜欢就早点下手。';

const calls = [];
const fixtureErrors = [];

const fixture = http.createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    assert.equal(request.url, '/v1/chat/completions');
    const payload = JSON.parse(Buffer.concat(chunks));
    const content = payload.messages.find(message => message.role === 'user').content;
    const text = typeof content === 'string' ? content : content.find(part => part.type === 'text').text;
    const prompt = JSON.parse(text);
    calls.push({ kind: prompt.kind, platform: prompt.platform });
    let answer;
    if (prompt.kind === 'viral_ranking') {
      answer = {
        lines: prompt.lines.map(line => {
          if (line.text === VO_LINE) return { lineIndex: line.lineIndex, candidates: [], voiceOverIndex: 0 };
          if (line.text === VO2_LINE) return { lineIndex: line.lineIndex, candidates: [], voiceOverIndex: 1 };
          if (line.text.includes('框架')) {
            return { lineIndex: line.lineIndex, candidates: [{ code: 'P3', score: 9 }, { code: 'P2', score: 5 }], voiceOverIndex: null };
          }
          return {
            lineIndex: line.lineIndex,
            candidates: [{ code: 'G1', score: 8 }, { code: 'P1', score: 7 }, { code: 'P2', score: 6 }],
            voiceOverIndex: null,
          };
        }),
      };
    } else if (prompt.kind === 'viral_point_filter') {
      answer = { keep: [1, 2] };
    } else if (prompt.kind === 'viral_template_analysis') {
      answer = { 说话感觉: '像朋友聊天', 开头词: ['你家'], 句长: '短句', 钩子套路: '先问一句', 结尾方式: '给理由', 禁用词: ['绝了'] };
    } else if (prompt.kind === 'viral_draft') {
      answer = {
        title: '补写的沙发文案', coverTitleParts: { primary: '补写主标题', secondary: '沙发怎么挑' }, note: '',
        segments: [
          { label: '钩子', text: VO2_LINE, refs: [] },
          { label: '痛点', text: '客厅不大，又怕真皮沙发显笨重。', refs: [1] },
          { label: '卖点', text: '这张用的半青皮，摸上去细腻，打理起来也方便。', refs: [2] },
          { label: '逼单', text: '想换沙发的点下方链接。', refs: [] },
        ],
      };
    } else if (prompt.kind === 'viral_repair') {
      answer = prompt.currentDraft;
    } else {
      throw new Error(`未知任务：${prompt.kind}`);
    }
    response.writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }));
  } catch (error) {
    fixtureErrors.push(String(error));
    if (!response.destroyed) response.writeHead(500).end('fixture contract failed');
  }
});
await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
const fixtureOrigin = `http://127.0.0.1:${fixture.address().port}`;

const socket = net.createServer();
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
const origin = `http://127.0.0.1:${port}`;

let server;
let browser;
let page;
let logs = '';
async function start() {
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(buildRoot, '.next/standalone'),
    env: {
      ...process.env,
      LIVE_MIXCUT_DATA_ROOT: root,
      CREATIVE_STUDIO_DATA_ROOT: root,
      HOSTNAME: '127.0.0.1',
      PORT: String(port),
      NEXT_TELEMETRY_DISABLED: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`production server exited ${server.exitCode}: ${logs}`);
    try { if ((await fetch(origin)).ok) return; } catch { /* startup */ }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error(`production server startup timed out: ${logs}`);
}
async function stop() {
  await stopTestServer(server, origin);
  server = null;
}
async function json(url, body, method = 'POST') {
  const response = await fetch(`${origin}${url}`, body === undefined ? undefined : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const value = await response.json();
  assert(response.ok, `${response.status}: ${JSON.stringify(value)}`);
  return value;
}

/** 停服务器后直接往 SQLite 里放素材、模板和「已写好的 AI 脚本」；这些数据本来由 02/04/05/07 的界面生产。 */
async function seed(projectId, batchId) {
  const { default: Database } = await import('better-sqlite3');
  const db = new Database(path.join(root, 'data', 'workbench.db'));
  try {
    db.pragma('foreign_keys=ON');
    const { runFfmpeg } = await import('../lib/ffmpeg.ts');
    const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
    const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
    const { organizeFormulaMaterialNotes, readFormulaMaterialNotes } = await import('../lib/live-mixcut/formula/material-notes.ts');
    const { saveFormulaSourceSpeechCache } = await import('../lib/live-mixcut/formula/speech-cache.ts');
    const { captureFormulaSpeechService } = await import('../lib/live-mixcut/formula/speech-provider.ts');
    const { VIDEO_ACTION_ANALYSIS_METHOD: method } = await import('../lib/media-core/adapters/video-analysis.ts');

    let colorSeed = 0x506070;
    const makeAsset = async (name, withAudio = false) => {
      colorSeed = (colorSeed + 0x1d47) & 0xffffff;
      const file = path.join(root, `${name}.mp4`);
      const color = `0x${colorSeed.toString(16).padStart(6, '0')}`;
      await runFfmpeg(withAudio
        ? ['-f', 'lavfi', '-i', `color=${color}:s=64x64:r=24:d=2`, '-f', 'lavfi',
          '-i', 'sine=frequency=440:duration=2', '-c:a', 'aac', '-c:v', 'libx264',
          '-pix_fmt', 'yuv420p', '-shortest', '-y', file]
        : ['-f', 'lavfi', '-i', `color=${color}:s=64x64:r=24:d=2`, '-c:v', 'libx264',
          '-pix_fmt', 'yuv420p', '-y', file]);
      return registerManagedCopy(db, projectId, { sourcePath: file });
    };
    const bind = async (name, sourcePath, withAudio = false) => registerFormulaAssetBinding(db, projectId, batchId,
      { assetId: await makeAsset(name, withAudio), sourcePath });
    const g1 = await bind('g1', '素材/G1_钩子镜头_悬念-抗造_全平台_单人出镜_猫爪划皮面.mp4');
    const p1 = await bind('p1', '素材/P1_产品展示_整体外观_全平台_无人出镜_沙发全景.mp4');
    const p2 = await bind('p2', '素材/P2_人物使用-体验_场景-客厅_全平台_单人出镜_全景体验.mp4');
    const p3 = await bind('p3', '素材/P3_产品卖点展示_细节-扶手_全平台_无人出镜_扶手特写.mp4');
    const vo1 = await bind('vo1', `素材/VO1_通用口播话术_口播-真人_全平台_单人出镜_“${VO_LINE}”.mp4`, true);
    const vo2 = await bind('vo2', `素材/VO2_通用口播话术_口播-真人_全平台_单人出镜_“${VO2_LINE}”.mp4`, true);
    saveFormulaSourceSpeechCache(db, projectId, { contentFingerprint: vo1.contentFingerprint,
      serviceIdentityJson: JSON.stringify(captureFormulaSpeechService().identity),
      result: { algorithmVersion: 'formula-source-speech/1', executionReady: false, assetId: vo1.assetId,
        contentFingerprint: vo1.contentFingerprint, status: 'transcribed', sourceId: 'fixture-source',
        mediaDurationUs: 5_000_000, reviewStatus: 'pending', text: `三二一开始。${VO_LINE}OK.`,
        words: [{ text: '三二一开始', startUs: 0, endUs: 1_200_000 }, { text: '养猫三年', startUs: 1_200_000, endUs: 2_000_000 },
          { text: '我终于敢买真皮沙发了', startUs: 2_000_000, endUs: 3_800_000 }],
        audioStreamIndex: 0, transcriptionIdentity: null } });
    saveFormulaSourceSpeechCache(db, projectId, { contentFingerprint: vo2.contentFingerprint,
      serviceIdentityJson: JSON.stringify(captureFormulaSpeechService().identity),
      result: { algorithmVersion: 'formula-source-speech/1', executionReady: false, assetId: vo2.assetId,
        contentFingerprint: vo2.contentFingerprint, status: 'transcribed', sourceId: 'fixture-source-2',
        mediaDurationUs: 5_000_000, reviewStatus: 'pending', text: `三二一开始。${VO2_LINE}OK.`,
        words: [{ text: '三二一开始', startUs: 0, endUs: 1_200_000 }, { text: '预算想买真皮沙发的', startUs: 1_200_000, endUs: 3_000_000 },
          { text: '机会来了', startUs: 3_000_000, endUs: 4_000_000 }],
        audioStreamIndex: 0, transcriptionIdentity: null } });
    const notes = readFormulaMaterialNotes(db, projectId, batchId);
    const vision = { id: 'fake-vision', name: '假画面', model: 'fake/1',
      analyze: async ({ sourceName }) => ({
        method, durationUs: 6_000_000, summary: /G1_|P3_/.test(sourceName ?? '') ? '手指抚摸沙发皮面，皮面纹理特写' : '沙发客厅全景', sellingPoints: [], semanticTags: [],
        qualityIssues: [], coverFrameTimesUs: [],
        usableRanges: [{ startUs: 0, endUs: 6_000_000, qualityScore: 0.9 }],
        scenes: [{ startUs: 0, endUs: 6_000_000, description: '画面内容', labels: [], qualityScore: 0.9 }],
        speechObservation: sourceName?.includes('VO')
          ? { onCamera: 'yes', reason: '人物对镜头说话' }
          : { onCamera: 'no', reason: '产品展示，无对镜口播' },
      }) };
    await organizeFormulaMaterialNotes(db, projectId, batchId,
      { expectedRevision: notes.revision, bindingIds: [g1.id, p1.id, p2.id, p3.id, vo1.id, vo2.id] }, vision);

    // 模板库：云朵真皮沙发已经被这次运行用过，补写只能用另一条。
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO live_mixcut_viral_template_libraries
      (id,revision,sourceFilename,sourceFingerprint,reportJson,importedAt) VALUES ('tpl-lib',1,'模板.xlsx','fp','{}',?)`).run(now);
    const insertTemplate = db.prepare(`INSERT INTO live_mixcut_viral_template_entries
      (id,libraryId,sourceRow,sourceTemplateId,category,subCategory,name,title,refText,structureText,structureSummary,status,statusReason,disabled,createdAt)
      VALUES (?, 'tpl-lib', ?, ?, '沙发', '真皮沙发', ?, ?, ?, '钩子>卖点>逼单', '先问一句再说顾虑', 'usable', NULL, 0, ?)`);
    insertTemplate.run('tpl-used', 1, 'tpl-1', '云朵真皮沙发', '客厅不大也能放的真皮沙发', REF_TEXT, now);
    insertTemplate.run('tpl-unused', 2, 'tpl-3', '意式极简沙发', '小客厅也能摆的意式沙发',
      '先聊客厅大小，再说皮面怎么挑，最后给一个下单理由。', now);
    insertTemplate.run('tpl-douyin', 3, 'tpl-dj381', '抖音沙发模板', '从侧面看靠背',
      '先看沙发侧面，再坐下感受靠背。', now);
    db.prepare("UPDATE live_mixcut_viral_template_entries SET scriptCode='DJ381' WHERE id='tpl-douyin'").run();

    const libraryId = 'ui-lib';
    db.prepare(`INSERT INTO live_mixcut_viral_selling_point_libraries
      (id,projectId,revision,sourceFingerprint,modelJson,status,reportJson,createdAt)
      VALUES (?,?,1,'fp','{}','ready',?,?)`).run(libraryId, projectId,
      JSON.stringify({ pages: [{ pageIndex: 0, filename: 'detail.png', width: 1200, height: 4000, tileCount: 1, productName: '云朵真皮沙发', category: '沙发', subCategory: '真皮沙发', brand: '' }] }), now);
    db.prepare(`INSERT INTO live_mixcut_viral_selling_points
      (id,libraryId,ordinal,title,factText,detail,evidence,limitsJson,checked,createdAt)
      VALUES (?,?,0,?,?,?,?,?,1,?)`).run('sp1', libraryId, '半青皮', '采用半青皮，皮面厚 1.2 毫米', '半青皮耐刮', '详情页原文', '[]', now);
    const runId = 'ui-review-edit-run';
    const frozen = {
      voLines: [VO_LINE, VO2_LINE], copies: 1,
      points: [
        { id: 'sp1', title: '半青皮', factText: '采用半青皮，皮面厚 1.2 毫米', detail: '半青皮耐刮', limits: [], checked: true },
        { id: 'sp2', title: '高靠背', factText: '靠背高 97 厘米', detail: '靠背 97 厘米', limits: [], checked: true },
      ],
      sellingPointLibraryId: libraryId, sellingPointRevision: 1, materialRevision: 1,
      templateCategory: '沙发',
      durations: { 淘宝信息流: 15, 抖音: 15 }, platformCounts: { 淘宝信息流: 2, 抖音: 1 },
      model: { providerId: 'ui-review-edit', providerName: '验收模型', model: 'fixture-review-edit' },
      promptVersion: 'viral-copy-v1', templateSnapshots: {},
    };
    db.prepare(`INSERT INTO live_mixcut_viral_write_runs
      (id,projectId,batchId,sellingPointLibraryId,state,phase,settingsJson,frozenJson,templatePlanJson,countsJson,errorsJson,callCount,message,startedAt,updatedAt)
      VALUES (?,?,?,NULL,'completed','done','{}',?,'[]','{}','[]',0,NULL,?,?)`)
      .run(runId, projectId, batchId, JSON.stringify(frozen), now, now);
    const insertScript = db.prepare(`INSERT INTO live_mixcut_viral_scripts
      (id,runId,projectId,batchId,templateEntryId,templateSnapshotJson,platform,copyIndex,ordinal,status,
       title,coverTitleJson,bodyText,linesJson,notesJson,callCount,errorMessage,createdAt,updatedAt)
      VALUES (?,?,?,?, 'tpl-used', ?, '淘宝信息流', ?,0,'ready','标题','{"primary":"","secondary":""}',?,?,'{}',1,NULL,?,?)`);
    const add = (id, copyIndex, kind) => {
      const lines = kind === 'vo'
        ? [
            { index: 1, text: VO_LINE, paragraph: 'hook', sellingPointIds: [], isVoiceOver: true, voIndex: 0 },
            { index: 2, text: '半青皮这个材质，钥匙划一下也不留印子。', paragraph: 'selling_point', sellingPointIds: ['sp1'], isVoiceOver: false, voIndex: null },
            { index: 3, text: '喜欢就点下方链接。', paragraph: 'cta', sellingPointIds: [], isVoiceOver: false, voIndex: null },
          ]
        : [
            { index: 1, text: '挑沙发先看皮面。', paragraph: 'hook', sellingPointIds: [], isVoiceOver: false, voIndex: null },
            { index: 2, text: '半青皮这个材质，钥匙划一下也不留印子。', paragraph: 'selling_point', sellingPointIds: ['sp1'], isVoiceOver: false, voIndex: null },
            { index: 3, text: '喜欢就点下方链接。', paragraph: 'cta', sellingPointIds: [], isVoiceOver: false, voIndex: null },
          ];
      insertScript.run(id, runId, projectId, batchId,
        JSON.stringify({ id: 'tpl-used', name: '云朵真皮沙发', title: '标题', refText: REF_TEXT,
          structureText: '钩子>卖点>逼单', structureSummary: '先问一句再说顾虑' }),
        copyIndex, lines.map(item => item.text).join('\n'), JSON.stringify(lines), now, now);
    };
    add('ui-s1', 1, 'vo');
    add('ui-s2', 2, 'selling');
  } finally {
    (await import('../lib/db.ts')).closeDb();
    db.close();
  }
}

try {
  await start();
  const provider = await json('/api/providers/script', {
    name: '验收模型', baseUrl: fixtureOrigin, apiKey: 'fake-key', model: 'fixture-review-edit',
    // 工单 13：整个实拍混剪只用一个「AI 模型」，列表只放支持视觉理解的模型。
    supportsVision: true,
  });
  browser = await chromium.launch({ headless: true, executablePath: packagedChromium });
  page = await browser.newPage({ viewport: { width: 1680, height: 1300 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(origin, { waitUntil: 'networkidle' });
  await page.getByTestId('new-live-mixcut-store').selectOption('K店');
  await page.getByTestId('new-live-mixcut-product-code').fill('VIRAL09');
  await page.getByTestId('new-live-mixcut-editor').fill('技术验收');
  await page.getByTestId('create-live-mixcut-button').click();
  await page.waitForURL(/\/live-mixcut\/[^/]+$/);
  const taskUrl = page.url();
  const projectId = taskUrl.split('/').at(-1);
  const { project } = await json(`/api/live-mixcut/projects/${projectId}`);
  const batchId = project.batchId;
  assert(projectId && batchId);

  await stop();
  await seed(projectId, batchId);
  await start();

  const reviewUrl = `/api/live-mixcut/viral/review?projectId=${encodeURIComponent(projectId)}&batchId=${encodeURIComponent(batchId)}`;
  const review = () => json(reviewUrl, undefined, 'GET');

  await page.goto(taskUrl, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
  await page.getByTestId('script-tab-review').click();
  await expect(page.getByRole('heading', { name: '审脚本表', exact: true })).toBeVisible({ timeout: 15_000 });

  // 在审脚本表直接打开和保存全文，配镜仍等到显式操作。
  const scheduleRequests = [];
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/live-mixcut/viral/review') {
      scheduleRequests.push(request.url());
    }
  });
  const model = page.getByRole('combobox', { name: 'AI 模型', exact: true });
  await model.selectOption(provider.id);
  await page.getByRole('button', { name: '编辑脚本', exact: true }).click();
  const editor = page.getByRole('textbox', { name: '脚本文案', exact: true });
  await expect(editor).toBeVisible({ timeout: 3000 });
  await expect(page.getByText('正在自动配镜…', { exact: true })).toHaveCount(0);
  await expect(model).toBeEnabled();
  const original = await editor.inputValue();
  const edited = original.replace('喜欢就点下方链接。', '\n喜欢的话就点下方链接。');
  assert.notEqual(edited, original);
  await editor.fill(edited);
  await page.getByRole('button', { name: '取消', exact: true }).click();
  assert.equal(await page.getByTestId('draft-fulltext').textContent(), original);
  await page.getByRole('button', { name: '编辑脚本', exact: true }).click();
  await editor.fill(edited);
  await page.getByRole('button', { name: '保存文案', exact: true }).click();
  await expect(editor).toHaveCount(0);
  assert.equal(await page.getByTestId('draft-fulltext').textContent(), edited);
  assert.deepEqual(scheduleRequests, [], '打开草稿编辑时不配镜');
  assert.deepEqual(calls, [], '打开、取消或保存草稿均不调用模型');
  assert.equal((await review()).state, 'needs_schedule');

  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
  await page.getByTestId('script-tab-review').click();
  assert.equal(await page.getByTestId('draft-fulltext').textContent(), edited, '刷新后仍保留全文和空行');
  await expect(page.getByRole('button', { name: '配镜并检查镜头', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '去生成设置', exact: true }).click();
  await expect(page.getByTestId('script-tab-settings')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('settings-selection-summary')).toContainText('已选 2 条脚本');
  assert.equal((await review()).state, 'needs_schedule', '打开生成设置仍保留未确认的文字草稿');
  assert.deepEqual(scheduleRequests, []);
  assert.deepEqual(calls, []);

  await page.getByTestId('script-tab-review').click();
  await expect(page.getByRole('button', { name: '编辑脚本', exact: true })).toBeEnabled();
  assert.equal(await page.getByTestId('draft-fulltext').textContent(), edited);
  await page.screenshot({ path: path.join(evidence, 'review-edit.png'), fullPage: true });
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(fixtureErrors, []);
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify({
    projectId, batchId, calls: calls.map(call => call.kind), pageErrors, fixtureErrors,
  }, null, 2));
  console.log('production viral draft review passed: edit, cancel, save, reload, settings without ranking');
} catch (error) {
  if (page) {
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
    fs.writeFileSync(path.join(evidence, 'failure.txt'),
      `${String(error)}\n${await page.locator('body').innerText().catch(() => '')}\n${JSON.stringify(calls)}`);
  }
  throw error;
} finally {
  if (browser) await browser.close();
  await stop();
  fixture.closeAllConnections();
  await new Promise(resolve => fixture.close(resolve));
  fs.writeFileSync(path.join(evidence, 'server.log'), logs);
  fs.rmSync(root, { recursive: true, force: true });
}
