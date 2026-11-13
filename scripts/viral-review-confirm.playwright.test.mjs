// 生产界面 + 公共 API + 本机回环假模型；SQLite、视频、迁移都是真的。
// 先 npm run build，再 node scripts/viral-review-confirm.playwright.test.mjs。
// 覆盖：已写好的脚本 → 审脚本表 → 配镜 → 确认 → 第二步列出脚本；不调用任何真实收费模型。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { chromium, expect } from '@playwright/test';

const buildRoot = path.resolve(process.env.LIVE_MIXCUT_TEST_BUILD_ROOT || '.');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'viral-review-confirm-ui-'));
const evidence = path.resolve(process.env.VIRAL_REVIEW_EVIDENCE || 'outputs/verification/08-viral-review-confirm');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png']) fs.rmSync(path.join(evidence, name), { force: true });

process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY = 'fake-asr-key';
process.env.CREATIVE_STUDIO_VOLC_ASR_URL = 'https://asr-fixture.invalid/transcribe';

const VO_LINE = '养猫三年，我终于敢买真皮沙发了。';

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
          return {
            lineIndex: line.lineIndex,
            candidates: [{ code: 'G1', score: 8 }, { code: 'P1', score: 7 }, { code: 'P2', score: 6 }],
            voiceOverIndex: null,
          };
        }),
      };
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

/** 停服务器后直接往 SQLite 里放素材和「已写好的 AI 脚本」；这些数据本来由 02/05/07 的界面生产。 */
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

    let colorSeed = 0x405060;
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
    saveFormulaSourceSpeechCache(db, projectId, { contentFingerprint: vo1.contentFingerprint,
      serviceIdentityJson: JSON.stringify(captureFormulaSpeechService().identity),
      result: { algorithmVersion: 'formula-source-speech/1', executionReady: false, assetId: vo1.assetId,
        contentFingerprint: vo1.contentFingerprint, status: 'transcribed', sourceId: 'fixture-source',
        mediaDurationUs: 5_000_000, reviewStatus: 'pending', text: `三二一开始。${VO_LINE}OK.`,
        words: [{ text: '三二一开始', startUs: 0, endUs: 1_200_000 }, { text: '养猫三年', startUs: 1_200_000, endUs: 2_000_000 },
          { text: '我终于敢买真皮沙发了', startUs: 2_000_000, endUs: 3_800_000 }],
        audioStreamIndex: 0, transcriptionIdentity: null } });
    const notes = readFormulaMaterialNotes(db, projectId, batchId);
    const vision = { id: 'fake-vision', name: '假画面', model: 'fake/1',
      analyze: async ({ sourceName }) => ({
        method, durationUs: 6_000_000, summary: '画面内容', sellingPoints: [], semanticTags: [],
        qualityIssues: [], coverFrameTimesUs: [],
        usableRanges: [{ startUs: 0, endUs: 6_000_000, qualityScore: 0.9 }],
        scenes: [{ startUs: 0, endUs: 6_000_000, description: '画面内容', labels: [], qualityScore: 0.9 }],
        speechObservation: sourceName?.includes('VO1')
          ? { onCamera: 'yes', reason: '人物对镜头说话' }
          : { onCamera: 'no', reason: '产品展示，无对镜口播' },
      }) };
    await organizeFormulaMaterialNotes(db, projectId, batchId,
      { expectedRevision: notes.revision, bindingIds: [g1.id, p1.id, p2.id, p3.id, vo1.id] }, vision);

    const now = new Date().toISOString();
    const runId = 'ui-run-1';
    const frozen = { voLines: [VO_LINE], copies: 1, points: [], sellingPointLibraryId: null,
      sellingPointRevision: 0, materialRevision: 1, durations: {}, platformCounts: {},
      model: { providerId: 'ui-ranking', providerName: '验收配镜模型', model: 'fixture-rank' },
      promptVersion: 'viral-copy-v1', templateSnapshots: {} };
    db.prepare(`INSERT INTO live_mixcut_viral_write_runs
      (id,projectId,batchId,sellingPointLibraryId,state,phase,settingsJson,frozenJson,templatePlanJson,countsJson,errorsJson,callCount,message,startedAt,updatedAt)
      VALUES (?,?,?,NULL,'completed','done','{}',?,'[]','{}','[]',0,NULL,?,?)`)
      .run(runId, projectId, batchId, JSON.stringify(frozen), now, now);
    const insertScript = db.prepare(`INSERT INTO live_mixcut_viral_scripts
      (id,runId,projectId,batchId,templateEntryId,templateSnapshotJson,platform,copyIndex,ordinal,status,
       title,coverTitleJson,bodyText,linesJson,notesJson,callCount,errorMessage,createdAt,updatedAt)
      VALUES (?,?,?,?,NULL,?,?,?,?,'ready','标题','{"primary":"","secondary":""}',?,?,'{}',1,NULL,?,?)`);
    const add = (id, copyIndex, kind) => {
      const lines = kind === 'vo'
        ? [
            { index: 1, text: VO_LINE, paragraph: 'hook', sellingPointIds: [], isVoiceOver: true, voIndex: 0 },
            { index: 2, text: '半青皮这个材质，钥匙划一下也不留印子。', paragraph: 'selling_point', sellingPointIds: [], isVoiceOver: false, voIndex: null },
            { index: 3, text: '喜欢就点下方链接。', paragraph: 'cta', sellingPointIds: [], isVoiceOver: false, voIndex: null },
          ]
        : [
            { index: 1, text: '挑沙发先看皮面。', paragraph: 'hook', sellingPointIds: [], isVoiceOver: false, voIndex: null },
            { index: 2, text: '半青皮这个材质，钥匙划一下也不留印子。', paragraph: 'selling_point', sellingPointIds: [], isVoiceOver: false, voIndex: null },
            { index: 3, text: '喜欢就点下方链接。', paragraph: 'cta', sellingPointIds: [], isVoiceOver: false, voIndex: null },
          ];
      insertScript.run(id, runId, projectId, batchId, JSON.stringify({ name: '云朵真皮沙发' }), '淘宝信息流', copyIndex, 0,
        lines.map(item => item.text).join('\n'), JSON.stringify(lines), now, now);
    };
    add('ui-s1', 1, 'vo');
    add('ui-s2', 2, 'selling');
  } finally {
    db.close();
  }
}

try {
  await start();
  const provider = await json('/api/providers/script', {
    name: '验收配镜模型', baseUrl: fixtureOrigin, apiKey: 'fake-key', model: 'fixture-rank',
    // 工单 13：整个实拍混剪只用一个「AI 模型」，列表只放支持视觉理解的模型。
    supportsVision: true,
  });
  browser = await chromium.launch({ headless: true,
    executablePath: path.resolve('packaging/runtime/chrome-headless-shell/chrome-headless-shell') });
  page = await browser.newPage({ viewport: { width: 1600, height: 1200 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(origin, { waitUntil: 'networkidle' });
  await page.getByTestId('new-live-mixcut-store').selectOption('K店');
  await page.getByTestId('new-live-mixcut-product-code').fill('VIRAL08');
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
  await page.goto(taskUrl, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByRole('radio', { name: 'AI 写脚本', exact: true }).check();
  await expect(page.getByRole('heading', { name: '审脚本表', exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/已写好 2 条文案（2 行），还没有配镜/)).toBeVisible();

  // 未配镜前：审表状态是 needs_schedule。
  let review = await json(reviewUrl, undefined, 'GET');
  assert.equal(review.state, 'needs_schedule');
  assert.equal(review.films.length, 0);

  // 配镜：选模型、开始配镜，出现整批报告和成片。
  await page.getByRole('combobox', { name: 'AI 模型', exact: true }).selectOption(provider.id);
  await page.getByRole('button', { name: '开始配镜', exact: true }).click();
  await expect(page.getByRole('heading', { name: '整批重合度报告', exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('第 1 条 · 第 1 份', { exact: true })).toBeVisible();
  await expect(page.getByText('卖点依据：无', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('第 2 条 · 第 1 份', { exact: true })).toBeVisible();
  await expect(page.getByText(/重合度不等于平台查重结果/).first()).toBeVisible();
  await expect(page.getByText(/VO1/).first()).toBeVisible();
  assert(calls.some(call => call.kind === 'viral_ranking' && call.platform === '淘宝信息流'));
  review = await json(reviewUrl, undefined, 'GET');
  assert.equal(review.state, 'scheduled');
  assert.equal(review.films.filter(film => film.status === 'planned').length, 2);
  assert(review.report.filmCount === 2);
  await page.screenshot({ path: path.join(evidence, '01-review-table.png'), fullPage: true });

  // 确认：写进现有脚本导入，第二步的脚本列表刷新出来。
  await page.getByRole('button', { name: '确认这批 AI 脚本', exact: true }).click();
  await expect(page.getByText(/已确认/).first()).toBeVisible({ timeout: 30_000 });
  review = await json(reviewUrl, undefined, 'GET');
  assert.equal(review.state, 'confirmed');
  assert(review.confirmation);
  await expect(page.getByRole('heading', { name: '选择脚本与生成设置', exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('checkbox', { name: '选择脚本 1', exact: true })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: '选择脚本 2', exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(evidence, '02-confirmed-step2.png'), fullPage: true });

  // 第二步保存生成设置：证明这批脚本可以被下游正常读取。
  await page.getByRole('button', { name: '保存生成设置', exact: true }).click();
  await expect(page.getByText('设置已保存', { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: path.join(evidence, '03-step2-settings-saved.png'), fullPage: true });

  assert.deepEqual(pageErrors, []);
  assert.deepEqual(fixtureErrors, []);
  fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify({
    projectId, batchId,
    calls: calls.map(call => call.kind),
    reviewStates: { scheduled: 'scheduled', confirmed: review.state },
    pageErrors, fixtureErrors,
  }, null, 2));
  console.log('production viral review UI passed: review, schedule, confirm, step2 scripts');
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
