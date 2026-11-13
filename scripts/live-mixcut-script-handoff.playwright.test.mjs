// 生产界面 + 公共 API + 本机回环假模型；SQLite、视频、迁移都是真的。
// 先 npm run build，再 node scripts/live-mixcut-script-handoff.playwright.test.mjs。
// 覆盖：原始文件名素材直接进入脚本、保存状态跨页可见、保存失败阻止启动、
// 整池写文案与配镜（M 编号公式）、审脚本表与确认。不调用任何真实收费模型。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import ExcelJS from 'exceljs';

const buildRoot = path.resolve(process.env.LIVE_MIXCUT_TEST_BUILD_ROOT || '.');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-mixcut-script-handoff-ui-'));
const evidence = path.resolve(process.env.LIVE_MIXCUT_HANDOFF_EVIDENCE || 'outputs/verification/10-script-handoff');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png']) fs.rmSync(path.join(evidence, name), { force: true });

process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY = 'fake-asr-key';
process.env.CREATIVE_STUDIO_VOLC_ASR_URL = 'https://asr-fixture.invalid/transcribe';
delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;
delete process.env.FINAL_EDIT_ALIGNMENT_MODEL;

const M1_SPEECH = '坐下去就不想起来';
const VO2_LINE = '到手就知道值不值。';
const REF_TEXT = '开头先问：你家客厅是不是也不大？\n中间说：挑沙发那阵子，我跑了很多家店。\n结尾给理由：喜欢就早点下手。';

const calls = [];
const fixtureErrors = [];
const state = { failFolderSaves: 0, holdFolderSave: false, releaseFolderSave: null, folderSaveHeld: false };

function held() {
  let notify;
  let release;
  const entered = new Promise(resolve => { notify = resolve; });
  const released = new Promise(resolve => { release = resolve; });
  return { entered, released, notify, release };
}

function normalized(value) {
  return String(value).normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
}

function draftAnswer() {
  return {
    title: '坐感舒服的沙发',
    coverTitleParts: { primary: '挑沙发先坐一坐', secondary: '看皮面' },
    note: '',
    segments: [
      { label: '钩子', text: M1_SPEECH, refs: [] },
      { label: '痛点', text: '怕猫抓，又怕不好打理，很多人挑沙发卡在这一步。', refs: [1] },
      { label: '卖点', text: '这张沙发用半青皮，坐上去踏实，打理也省心。', refs: [2] },
      { label: '逼单', text: '点下方链接看看。', refs: [] },
    ],
  };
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
    const kind = String(prompt.kind ?? '').replace(/^viral_/, '');
    calls.push({ kind, prompt });
    let answer;
    if (kind === 'filter') answer = { keep: [1, 2] };
    else if (kind === 'style') {
      answer = { 说话感觉: '像朋友聊天', 开头词: ['你家'], 句长: '短句', 钩子套路: '先问一句', 结尾方式: '给理由', 禁用词: ['绝了'] };
    } else if (kind === 'draft') answer = draftAnswer();
    else if (kind === 'humanize' || kind === 'smooth') {
      answer = { text: prompt.segments.map(segment => `${segment.label}${segment.text}`).join('\n') };
    } else if (kind === 'note') answer = { note: '保留先问后答，再讲皮面和坐感。' };
    else if (kind === 'length') answer = prompt.currentDraft;
    else if (kind === 'ranking') {
      answer = {
        lines: prompt.lines.map(line => {
          const voiceIndex = prompt.voiceLines.findIndex(item => normalized(item.text) === normalized(line.text));
          if (voiceIndex >= 0) return { lineIndex: line.lineIndex, candidates: [], voiceOverIndex: voiceIndex };
          if (line.text.includes('半青皮')) {
            return { lineIndex: line.lineIndex, candidates: [{ code: 'P3', score: 10 }, { code: 'P1', score: 5 }], voiceOverIndex: null };
          }
          if (line.text.includes('点下方链接')) {
            return { lineIndex: line.lineIndex, candidates: [{ code: 'P4', score: 9 }, { code: 'P1', score: 4 }], voiceOverIndex: null };
          }
          return { lineIndex: line.lineIndex, candidates: [{ code: 'P1', score: 8 }, { code: 'P3', score: 6 }], voiceOverIndex: null };
        }),
      };
    } else if (kind === 'compare_selling_points_with_materials') {
      answer = { matches: [{ pointId: 'SP1', materialCodes: ['M1'] }] };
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
  throw new Error('production server startup timed out');
}
async function stop() {
  if (!server || server.exitCode !== null) return;
  const owned = server;
  owned.kill('SIGTERM');
  await new Promise(resolve => {
    const timer = setTimeout(() => { owned.kill('SIGKILL'); resolve(); }, 15_000);
    owned.once('exit', () => { clearTimeout(timer); resolve(); });
  });
  assert.equal(owned.exitCode, 0);
}
async function json(url, body, method = 'POST') {
  const response = await fetch(`${origin}${url}`, body === undefined ? undefined : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const value = await response.json();
  assert(response.ok, `${response.status}: ${JSON.stringify(value)}`);
  return value;
}

/** 停服务器后直接往 SQLite 里放真实媒体和分析结果；写文案与配镜全部走生产接口。 */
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
    const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
    const { saveFormulaMaterialFolders } = await import('../lib/live-mixcut/formula/material-folder-store.ts');
    const { importViralTemplateLibrary } = await import('../lib/live-mixcut/viral/templates.ts');
    const { VIDEO_ACTION_ANALYSIS_METHOD: method } = await import('../lib/media-core/adapters/video-analysis.ts');

    let colorSeed = 0x607080;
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
    const bind = async (name, sourcePath, options = {}) => registerFormulaAssetBinding(db, projectId, batchId, {
      assetId: await makeAsset(name, options.withAudio),
      sourcePath,
      assignDefaultCode: options.assignDefaultCode,
    });

    const m1 = await bind('raw-phone-clip', '手机/IMG_20261113_123456.mp4',
      { withAudio: true, assignDefaultCode: true });
    assert.equal(m1.logicalCode, 'M1');
    const p1 = await bind('p1', '素材/P1_产品展示_整体外观_全平台_无人出镜_沙发全景.mp4');
    const p3 = await bind('p3', '素材/P3_产品卖点展示_细节-扶手_全平台_无人出镜_扶手特写.mp4');
    const p4 = await bind('p4', '素材/P4_产品卖点展示_细节-坐感_全平台_无人出镜_坐感特写.mp4');
    const p5 = await bind('p5', '素材/P5_产品展示_细节-靠背_全平台_无人出镜_靠背特写.mp4');
    const g2 = await bind('g2', '素材/G2_钩子镜头_悬念-抗造_小红书_单人出镜.mp4');
    const vo2 = await bind('vo2', `素材/VO2_通用口播话术_口播-真人_全平台_单人出镜_“${VO2_LINE}”.mp4`,
      { withAudio: true });

    const speechService = captureFormulaSpeechService();
    saveFormulaSourceSpeechCache(db, projectId, {
      contentFingerprint: m1.contentFingerprint,
      serviceIdentityJson: JSON.stringify(speechService.identity),
      result: {
        algorithmVersion: 'formula-source-speech/1', executionReady: false, assetId: m1.assetId,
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
    saveFormulaSourceSpeechCache(db, projectId, {
      contentFingerprint: vo2.contentFingerprint,
      serviceIdentityJson: JSON.stringify(speechService.identity),
      result: {
        algorithmVersion: 'formula-source-speech/1', executionReady: false, assetId: vo2.assetId,
        contentFingerprint: vo2.contentFingerprint, status: 'transcribed', sourceId: 'fixture-vo2',
        mediaDurationUs: 2_000_000, reviewStatus: 'pending', text: `三二一开始。${VO2_LINE}OK.`,
        words: [
          { text: '三二一开始', startUs: 0, endUs: 300_000 },
          { text: '到手就知道', startUs: 400_000, endUs: 900_000 },
          { text: '值不值', startUs: 900_000, endUs: 1_300_000 },
          { text: 'OK', startUs: 1_700_000, endUs: 1_800_000 },
        ],
        audioStreamIndex: 0, transcriptionIdentity: null,
      },
    });

    const visionBySource = (sourceName = '') => {
      if (sourceName.includes('IMG_20261113_123456')) {
        return { summary: '人物坐在沙发上对镜头说话', speechObservation: { onCamera: 'yes', reason: '人物对镜头说话' } };
      }
      if (sourceName.includes('P3')) {
        return { summary: '扶手细节，手指划过皮面', speechObservation: { onCamera: 'no', reason: '产品细节展示，无对镜口播' } };
      }
      if (sourceName.includes('P4')) {
        return { summary: '坐垫回弹，人物试坐', speechObservation: { onCamera: 'no', reason: '体验展示，无对镜口播' } };
      }
      if (sourceName.includes('P5')) {
        return { summary: '靠背细节，手掌压过皮面', speechObservation: { onCamera: 'no', reason: '产品细节展示，无对镜口播' } };
      }
      if (sourceName.includes('G2')) {
        return { summary: '沙发承重演示', speechObservation: { onCamera: 'no', reason: '承重演示，无对镜口播' } };
      }
      if (sourceName.includes('VO2')) {
        return { summary: '人物对镜头说预算', speechObservation: { onCamera: 'yes', reason: '人物对镜头说话' } };
      }
      return { summary: '沙发整体外观', speechObservation: { onCamera: 'no', reason: '产品展示，无对镜口播' } };
    };
    const notes = readFormulaMaterialNotes(db, projectId, batchId);
    await organizeFormulaMaterialNotes(db, projectId, batchId, {
      expectedRevision: notes.revision,
      bindingIds: [m1.id, p1.id, p3.id, p4.id, p5.id, g2.id, vo2.id],
    }, {
      id: 'fixture-vision', name: '可控画面', model: 'fixture-vision/1',
      analyze: async ({ sourceName }) => {
        const fact = visionBySource(sourceName ?? '');
        return {
          method, durationUs: 2_000_000, summary: fact.summary, sellingPoints: [], semanticTags: [],
          qualityIssues: [], coverFrameTimesUs: [300_000],
          usableRanges: [{ startUs: 200_000, endUs: 1_800_000, qualityScore: 0.9 }],
          scenes: [{ startUs: 0, endUs: 2_000_000, description: fact.summary, labels: [], qualityScore: 0.9 }],
          speechObservation: fact.speechObservation,
        };
      },
    });

    const view = readFormulaMaterialView(db, projectId, batchId);
    const folderRevision = assetId => view.items.find(item => item.assetId === assetId).foldersRevision;
    saveFormulaMaterialFolders(db, projectId, batchId, {
      assetId: m1.assetId, folders: ['hook_opening'], expectedRevision: folderRevision(m1.assetId),
    });
    saveFormulaMaterialFolders(db, projectId, batchId, {
      assetId: p1.assetId, folders: ['selling_process'], expectedRevision: folderRevision(p1.assetId),
    });
    saveFormulaMaterialFolders(db, projectId, batchId, {
      assetId: p3.assetId, folders: ['promo_ending'], expectedRevision: folderRevision(p3.assetId),
    });
    saveFormulaMaterialFolders(db, projectId, batchId, {
      assetId: g2.assetId, folders: ['hook_opening'], expectedRevision: folderRevision(g2.assetId),
    });

    const now = new Date().toISOString();
    const libraryId = 'handoff-ui-lib';
    db.prepare(`INSERT INTO live_mixcut_viral_selling_point_libraries
      (id,projectId,revision,sourceFingerprint,modelJson,status,reportJson,createdAt)
      VALUES (?,?,1,'fp','{}','ready',?,?)`).run(libraryId, projectId,
      JSON.stringify({ pages: [{ pageIndex: 0, filename: '详情.jpg', width: 1200, height: 4000, tileCount: 1,
        productName: '云朵沙发', category: '沙发', brand: '' }] }), now);
    const insertPoint = db.prepare(`INSERT INTO live_mixcut_viral_selling_points
      (id,libraryId,ordinal,title,factText,detail,evidence,limitsJson,checked,createdAt)
      VALUES (?,?,?,?,?,?,?,?,1,?)`);
    insertPoint.run('handoff-sp1', libraryId, 0, '半青皮', '采用半青皮，皮面厚 1.2 毫米', '半青皮耐刮', '详情页原文一', '[]', now);
    insertPoint.run('handoff-sp2', libraryId, 1, '高靠背', '靠背高 97 厘米', '靠背 97 厘米', '详情页原文二', '[]', now);

    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet('沙发');
    sheet.addRow(['脚本编号', '类目', '子类目', '模板名称', '标题', '参考文案', '结构拆解', '结构摘要', '模板ID']);
    sheet.addRow(['J1', '沙发', '真皮沙发', '云朵真皮沙发', '客厅不大也能放的真皮沙发', REF_TEXT,
      '钩子>痛点>卖点>逼单', '先问一句再说顾虑', 'tpl-handoff']);
    await importViralTemplateLibrary(db, { bytes: Buffer.from(await book.xlsx.writeBuffer()), filename: '模板.xlsx' });

    return { m1AssetId: m1.assetId };
  } finally {
    db.close();
  }
}

try {
  await start();
  const provider = await json('/api/providers/script', {
    name: '交接验收模型', baseUrl: fixtureOrigin, apiKey: 'fake-key', model: 'fixture-handoff',
    supportsVision: true,
  });
  browser = await chromium.launch({ headless: true,
    executablePath: path.resolve('packaging/runtime/chrome-headless-shell/chrome-headless-shell') });
  page = await browser.newPage({ viewport: { width: 1600, height: 1200 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  const writePosts = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().includes('/viral/write-runs?')) writePosts.push(request.url());
  });

  await page.goto(origin, { waitUntil: 'networkidle' });
  await page.getByTestId('new-live-mixcut-store').selectOption('K店');
  await page.getByTestId('new-live-mixcut-product-code').fill('HANDOFF10');
  await page.getByTestId('new-live-mixcut-editor').fill('技术验收');
  await page.getByTestId('create-live-mixcut-button').click();
  await page.waitForURL(/\/live-mixcut\/[^/]+$/);
  const taskUrl = page.url();
  const projectId = taskUrl.split('/').at(-1);
  const { project } = await json(`/api/live-mixcut/projects/${projectId}`);
  const batchId = project.batchId;
  assert(projectId && batchId);

  await stop();
  const seeded = await seed(projectId, batchId);
  await start();

  // 保存请求可被测试延迟或打回；其余请求照常走真实服务。
  let holdGate = null;
  await page.route('**/api/live-mixcut/batches/*/formula/material-folders*', async route => {
    const url = new URL(route.request().url());
    if (route.request().method() !== 'PATCH' || !url.pathname.endsWith('/material-folders')) {
      await route.continue();
      return;
    }
    if (state.failFolderSaves > 0) {
      state.failFolderSaves -= 1;
      await route.fulfill({ status: 500, contentType: 'application/json',
        body: JSON.stringify({ message: '测试保存失败' }) });
      return;
    }
    if (state.holdFolderSave && holdGate) {
      state.holdFolderSave = false;
      state.folderSaveHeld = true;
      state.notifyFolderSaveHeld?.();
      await holdGate.released;
    }
    await route.continue();
  });

  const viewUrl = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/material-view?projectId=${encodeURIComponent(projectId)}`;
  const reviewUrl = `/api/live-mixcut/viral/review?projectId=${encodeURIComponent(projectId)}&batchId=${encodeURIComponent(batchId)}`;

  await page.goto(taskUrl, { waitUntil: 'networkidle' });
  await expect(page.getByTestId('material-browser')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('material-result-count')).toHaveText(/^7 /);
  await page.getByTestId(`material-card-${seeded.m1AssetId}`).click();
  await expect(page.getByLabel('素材预览与所属文件夹')).toContainText('IMG_20261113_123456.mp4');
  await page.screenshot({ path: path.join(evidence, '01-material-pool.png'), fullPage: true });

  // 1. 导航只做跳转：保存还没回来也能进脚本页，脚本页仍显示保存中。
  const gate = held();
  holdGate = gate;
  state.holdFolderSave = true;
  const folderPanel = page.locator('[data-material-category-panel]').last();
  await folderPanel.locator('input[data-folder-id="selling_process"]').check();
  await expect.poll(() => state.folderSaveHeld, { timeout: 10_000 }).toBe(true);
  await expect(page.getByTestId('material-save-summary')).toContainText('分类保存中');
  await page.getByTestId('material-enter-scripts').click();
  await expect(page.getByRole('radio', { name: 'AI 写脚本', exact: true })).toBeVisible({ timeout: 15_000 });
  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
  await expect(page.getByTestId('write-folder-save-pending')).toContainText('素材分类还在保存');
  gate.release();
  await expect(page.getByTestId('write-folder-save-pending')).toHaveCount(0, { timeout: 15_000 });
  const savedView = await json(viewUrl, undefined, 'GET');
  assert.deepEqual(savedView.items.find(item => item.assetId === seeded.m1AssetId).folders,
    ['hook_opening', 'selling_process'], '导航期间的分类保存最终落库');

  // 2. 保存失败：可撤销；再次失败可重试。失败时写脚本必须在 POST 前被拦住。
  await page.getByRole('button', { name: '准备素材', exact: true }).click();
  await expect(page.getByTestId('material-browser')).toBeVisible();
  await page.getByTestId(`material-card-${seeded.m1AssetId}`).click();
  state.failFolderSaves = 1;
  await page.locator('[data-material-category-panel]').last().locator('input[data-folder-id="promo_ending"]').check();
  await expect(page.getByText('测试保存失败', { exact: true })).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('material-enter-scripts').click();
  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
  await page.getByRole('combobox', { name: 'AI 模型', exact: true }).selectOption(provider.id);
  await page.getByRole('checkbox', { name: '写 淘宝信息流 的脚本', exact: true }).check();
  await page.getByLabel('淘宝信息流 写几条', { exact: true }).fill('1');
  await expect(page.getByTestId('write-folder-save-blocked')).toBeVisible();
  await page.getByRole('button', { name: '写脚本', exact: true }).click();
  await expect(page.getByTestId('write-folder-save-blocked')).toContainText('没有保存成功');
  assert.equal(writePosts.length, 0, '保存失败时没有发出写脚本 POST');
  await page.getByRole('button', { name: '撤销未保存改动', exact: true }).click();
  await expect(page.getByTestId('write-folder-save-blocked')).toHaveCount(0);

  await page.getByRole('button', { name: '准备素材', exact: true }).click();
  await expect(page.getByTestId('material-browser')).toBeVisible();
  await page.getByTestId(`material-card-${seeded.m1AssetId}`).click();
  state.failFolderSaves = 1;
  await page.locator('[data-material-category-panel]').last().locator('input[data-folder-id="promo_ending"]').check();
  await expect(page.getByText('测试保存失败', { exact: true })).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('material-enter-scripts').click();
  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
  await expect(page.getByTestId('write-folder-save-blocked')).toBeVisible();
  await page.getByRole('button', { name: '重试保存', exact: true }).click();
  await expect(page.getByTestId('write-folder-save-blocked')).toHaveCount(0, { timeout: 15_000 });
  const retriedView = await json(viewUrl, undefined, 'GET');
  assert.deepEqual(retriedView.items.find(item => item.assetId === seeded.m1AssetId).folders,
    ['hook_opening', 'selling_process', 'promo_ending'], '重试保存成功后写入最新用途');

  // 3. 实际写文案：模型只收到整池候选和真实原声引用，G2 只标小红书不进淘宝清单。
  await expect(page.getByRole('radio', { name: 'AI 写脚本', exact: true })).toBeChecked();
  await page.getByRole('combobox', { name: 'AI 模型', exact: true }).selectOption(provider.id);
  await page.getByRole('checkbox', { name: '写 淘宝信息流 的脚本', exact: true }).check();
  await page.getByLabel('淘宝信息流 写几条', { exact: true }).fill('1');
  await page.getByRole('button', { name: '写脚本', exact: true }).click();
  await expect(page.getByText('第 1 条', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('heading', { name: '审脚本表', exact: true })).toBeVisible({ timeout: 15_000 });
  const reviewPanel = page.getByTestId('viral-review-panel');
  await reviewPanel.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(reviewPanel.getByRole('button', { name: '开始配镜', exact: true })).toBeVisible({ timeout: 20_000 });
  assert.equal(writePosts.length, 1, '保存成功后真正发出一次写脚本 POST');

  const draftCall = calls.find(call => call.kind === 'draft');
  assert(draftCall, '写文案模型被真实调用');
  const draftMaterials = draftCall.prompt.materialGroups.flatMap(group => group.items);
  const draftCodes = draftMaterials.map(item => item.code);
  assert.deepEqual([...draftCodes].sort(), ['P1', 'P3', 'P4', 'P5'], '音频文件不当画面，G2 不跨平台');
  const draftM1 = draftMaterials.find(item => item.code === 'M1');
  assert.equal(draftM1, undefined, '口播素材不重复进画面清单');
  const draftP1 = draftMaterials.find(item => item.code === 'P1');
  assert.deepEqual(draftP1.folders, ['selling_process'], '写文案读保存后的真实用途');
  const voiceLines = draftCall.prompt.voiceOverLines;
  assert.deepEqual(voiceLines.map(item => [item.logicalCode, item.lineSource, item.line]).sort(),
    [['M1', 'source_speech', M1_SPEECH], ['VO2', 'planned_line', VO2_LINE]]);
  assert.equal(voiceLines.find(item => item.logicalCode === 'M1').actualText, M1_SPEECH);

  // 4. 配镜：真实 AI 排序 + 纪律计算，公式使用软件编号 M1 开头。
  await page.getByRole('combobox', { name: 'AI 模型', exact: true }).selectOption(provider.id);
  await page.getByRole('button', { name: '开始配镜', exact: true }).click();
  await expect(page.getByRole('heading', { name: '整批重合度报告', exact: true })).toBeVisible({ timeout: 60_000 });
  const rankingCall = calls.find(call => call.kind === 'ranking');
  assert(rankingCall, '配镜模型被真实调用');
  const rankingCodes = rankingCall.prompt.materials.map(item => item.code);
  assert.deepEqual([...rankingCodes].sort(), ['P1', 'P3', 'P4', 'P5'], '配镜只给这个平台的画面素材');
  assert.equal(rankingCall.prompt.materials.find(item => item.code === 'P1').folders.includes('selling_process'), true);
  assert(rankingCall.prompt.voiceLines.some(item => item.text === M1_SPEECH));

  const review = await json(reviewUrl, undefined, 'GET');
  assert.equal(review.state, 'scheduled');
  const film = review.films.find(item => item.status === 'planned');
  assert(film, '审脚本表有真实成片');
  assert.equal(film.formula.split(' ')[0], 'M1', '编号公式从 M1 开始');
  assert.deepEqual(film.slots.map(slot => slot.code), film.formula.split(' '), '公式与镜头编号一致');
  await expect(page.getByText(new RegExp(`公式：${film.formula}`)).first()).toBeVisible();
  await page.screenshot({ path: path.join(evidence, '02-review-formula.png'), fullPage: true });

  // 5. 确认进入第二步脚本列表；已确认行保留 M 编号公式。
  await page.getByRole('button', { name: '确认这批 AI 脚本', exact: true }).click();
  await expect(page.getByText(/已确认/).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('heading', { name: '选择脚本与生成设置', exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('checkbox', { name: '选择脚本 1', exact: true })).toBeVisible();
  const confirmed = await json(reviewUrl, undefined, 'GET');
  assert.equal(confirmed.state, 'confirmed');
  const imports = await json(`/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/imports?projectId=${encodeURIComponent(projectId)}`,
    undefined, 'GET');
  assert(imports.scripts.rows.some(row => String(row.originalFormula).split(' ')[0] === 'M1'));
  await page.screenshot({ path: path.join(evidence, '03-confirmed-step2.png'), fullPage: true });

  // 6. 空素材批次显示真实空状态，不拿演示素材或旧批次数据补齐。
  const empty = await json('/api/live-mixcut/batches', { projectId, name: '空素材批次', copyInputs: false });
  await page.evaluate(([key, batchId]) => sessionStorage.setItem(key, batchId),
    [`creative-studio:live-mixcut-last-batch:${projectId}`, empty.batch.id]);
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
  await expect(page.getByTestId('write-empty-materials')).toContainText('不会用演示素材或旧存档补齐', { timeout: 15_000 });
  const emptyOverview = await json(`/api/live-mixcut/viral/write-runs?projectId=${encodeURIComponent(projectId)}`
    + `&batchId=${encodeURIComponent(empty.batch.id)}`, undefined, 'GET');
  assert.equal(emptyOverview.readiness.materialCount, 0);
  assert.equal(emptyOverview.scripts.length, 0);
  await page.screenshot({ path: path.join(evidence, '04-empty-batch.png'), fullPage: true });

  assert.deepEqual(pageErrors, []);
  assert.deepEqual(fixtureErrors, []);
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify({
    projectId, batchId, providerId: provider.id,
    emptyBatchId: empty.batch.id,
    m1AssetId: seeded.m1AssetId,
    calls: calls.map(call => call.kind),
    draftCodes, rankingCodes, formula: film.formula,
    emptyMaterialCount: emptyOverview.readiness.materialCount,
    reviewStates: { scheduled: review.state, confirmed: confirmed.state },
    pageErrors, fixtureErrors,
  }, null, 2));
  console.log('production script handoff UI passed: direct navigation, save status, blocked start, whole-pool write, M-code formula, review and confirm');
} catch (error) {
  if (page) {
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
    fs.writeFileSync(path.join(evidence, 'failure.txt'),
      `${String(error)}\n${await page.locator('body').innerText().catch(() => '')}\n${JSON.stringify(calls.map(call => call.kind))}`);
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
