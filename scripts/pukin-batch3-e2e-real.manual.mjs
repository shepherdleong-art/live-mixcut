/**
 * 工单 06 端到端（真实供应商版）。
 *
 * 在真实数据根的**副本**上跑生产界面：批次 3 全选 10 条 → 「只选可生成的 1 条」
 * → 只剩脚本 04 → 另点「生成」→ 只为 04 开工一次。
 *
 * 与 fixture 版的区别：不改任何供应商地址，使用 `.env.local` 里的真实 Key 和真实
 * 配音/识别服务（用户已明确授权）。因此会产生少量真实调用与费用。
 *
 * 用法：
 *   npm run build
 *   node scripts/pukin-batch3-e2e-real.manual.mjs "<真实数据根>"
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import Database from 'better-sqlite3';

const sourceRoot = process.argv[2];
assert.ok(sourceRoot && path.isAbsolute(sourceRoot), '请显式提供真实数据根的绝对路径，本验收会调用付费供应商');
const REAL_ROOT = fs.realpathSync(sourceRoot);
assert.ok(fs.existsSync(path.join(REAL_ROOT, 'data', 'workbench.db')), '数据根缺少 data/workbench.db');
const evidence = path.resolve('outputs/verification/16-batch3-generate-real');
fs.mkdirSync(evidence, { recursive: true });
for (const name of ['failure.txt', 'failure.png', 'result.json']) fs.rmSync(path.join(evidence, name), { force: true });
assert.ok(fs.existsSync(path.resolve('.next/standalone/server.js')), '请先完成 npm run build');

const PROJECT_ID = '8c77d886-e71a-4fc7-aa84-455d17fd3752';
const BATCH_ID = '70184a87-fc95-4f67-b660-bc220f02f799';

/** 从真实数据根的 .env.local 读环境变量（只读进本进程，不复制、不打印）。 */
function readEnvLocal() {
  const envFile = path.join(REAL_ROOT, '.env.local');
  const result = {};
  if (!fs.existsSync(envFile)) return result;
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (value) result[match[1]] = value;
  }
  return result;
}

/** 建一个只含数据库的副本（原片是 G:\ 链接来源，不需要复制媒体）。 */
function prepareCopy() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pukin-b3-real-'));
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'storage'), { recursive: true });
  for (const name of ['workbench.db', 'workbench.db-wal', 'workbench.db-shm']) {
    const from = path.join(REAL_ROOT, 'data', name);
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(dir, 'data', name));
  }
  // 公司供应商（LiteLLM 网关）的就绪判断要看 config.yaml 和 storage/run/stack.json；
  // 复制这两份配置，让副本沿用你正在运行的本机网关（不含任何密钥）。
  const config = path.join(REAL_ROOT, 'config.yaml');
  if (fs.existsSync(config)) fs.copyFileSync(config, path.join(dir, 'config.yaml'));
  fs.mkdirSync(path.join(dir, 'storage', 'run'), { recursive: true });
  const stack = path.join(REAL_ROOT, 'storage', 'run', 'stack.json');
  if (fs.existsSync(stack)) fs.copyFileSync(stack, path.join(dir, 'storage', 'run', 'stack.json'));
  return dir;
}

const dataRoot = prepareCopy();
const dbFile = path.join(dataRoot, 'data', 'workbench.db');

const socket = net.createServer();
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
const origin = `http://127.0.0.1:${port}`;
let server;
let browser;
let page;
let logs = '';

const read = (sql, ...args) => {
  const db = new Database(dbFile, { readonly: true });
  try { return db.prepare(sql).get(...args); } finally { db.close(); }
};
const requestCount = () => read(
  'SELECT count(*) AS n FROM live_mixcut_formula_generation_requests WHERE batchId=?', BATCH_ID).n;
const generationOutputs = () => {
  const db = new Database(dbFile, { readonly: true });
  try {
    return db.prepare(`SELECT o.scriptNumber,o.copyIndex,o.planId FROM live_mixcut_formula_generation_outputs o
      JOIN live_mixcut_formula_generation_requests r ON r.id=o.requestId
      WHERE r.batchId=? ORDER BY o.scriptNumber,o.copyIndex`).all(BATCH_ID);
  } finally { db.close(); }
};
const taskSnapshot = () => {
  const db = new Database(dbFile, { readonly: true });
  try {
    return db.prepare(`SELECT t.workType,t.status,t.targetKind,count(*) AS n
      FROM live_mixcut_tasks t WHERE t.batchId=? GROUP BY t.workType,t.status,t.targetKind
      ORDER BY t.workType,t.status`).all(BATCH_ID);
  } finally { db.close(); }
};

try {
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve('.next/standalone'),
    env: {
      ...process.env,
      ...readEnvLocal(),
      LIVE_MIXCUT_DATA_ROOT: dataRoot,
      CREATIVE_STUDIO_DATA_ROOT: dataRoot,
      CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE: '1',
      NEXT_TELEMETRY_DISABLED: '1',
      HOSTNAME: '127.0.0.1',
      PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });
  const deadline = Date.now() + 90_000;
  for (;;) {
    if (server.exitCode !== null) throw new Error(`服务退出 ${server.exitCode}: ${logs.slice(-2000)}`);
    try { if ((await fetch(origin)).ok) break; } catch { /* 启动中 */ }
    if (Date.now() > deadline) throw new Error(`启动超时: ${logs.slice(-2000)}`);
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert.equal(requestCount(), 0, '副本起点应当还没有生成请求');

  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));

  // 128 个链接来源要逐个核验，等 networkidle 会超时；改成等界面出现。
  await page.goto(`${origin}/live-mixcut/${PROJECT_ID}`, { waitUntil: 'domcontentloaded', timeout: 90_000 });
  // 打开时默认是任务的主批次（114 段）；从批次列表切到「批次 3」（128 段）。
  // 侧栏在第 1 步是折叠的；先点「批次概览」把它展开。
  const overviewToggle = page.getByRole('button', { name: '批次概览', exact: true });
  await expect(overviewToggle).toBeVisible({ timeout: 90_000 });
  if (await overviewToggle.getAttribute('aria-expanded') === 'false') await overviewToggle.click();
  const batchItem = page.locator(`[data-testid="live-mixcut-batch-${BATCH_ID}"]`);
  await batchItem.first().waitFor({ state: 'attached', timeout: 90_000 });
  await batchItem.first().locator('button').first().click({ timeout: 60_000 });
  // 展开过的抽屉在切换后收起，等主区域加载批次 3。
  await expect(page.locator('strong[title="批次 3"]')).toBeVisible({ timeout: 120_000 });
  await expect(page.getByRole('button', { name: '准备素材', exact: true })).toHaveAttribute('aria-current', 'step');
  // 第一步挂载后要读整批资料；等就绪面板出现再断言计数。
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByTestId('material-menu-status').click({ timeout: 120_000 });
  await expect(page.getByTestId('material-readiness')).toBeVisible({ timeout: 120_000 });
  await page.getByTestId('material-readiness').scrollIntoViewIfNeeded();
  await expect(page.getByTestId('material-readiness-count-all')).toContainText('128');
  await expect(page.getByTestId('material-readiness-count-pending')).toContainText('18');
  await page.screenshot({ path: path.join(evidence, '01-batch3-readiness.png'), fullPage: true });

  await page.getByRole('button', { name: '脚本与口播', exact: true }).click();
  await page.getByTestId('script-tab-settings').click();
  await expect(page.getByTestId('settings-selection-summary')).toContainText('已选 10 条', { timeout: 30_000 });
  await expect(page.getByTestId('settings-readiness-summary')).toContainText('可生成 1 条');
  await expect(page.getByTestId('settings-readiness-summary')).toContainText('有缺口 9 条');
  await expect(page.getByTestId('settings-readiness')).toContainText('11 段');
  await page.screenshot({ path: path.join(evidence, '02-all-selected.png'), fullPage: true });

  await page.getByTestId('settings-only-ready').click();
  await expect(page.getByTestId('settings-selection-summary')).toContainText('已选 1 条', { timeout: 30_000 });
  await expect(page.getByTestId('settings-readiness-summary')).toContainText('可生成 1 条');
  await expect(page.getByTestId('settings-readiness')).not.toContainText('有缺口');
  const selectedNumbers = await page.evaluate(() => [...document.querySelectorAll('table tbody tr')]
    .map(row => row.querySelector('td')?.textContent?.trim()).filter(Boolean));
  assert.deepEqual(selectedNumbers, ['4'], `只选可生成后应只剩脚本 04，实际 ${JSON.stringify(selectedNumbers)}`);
  await page.screenshot({ path: path.join(evidence, '03-only-ready-04.png'), fullPage: true });
  assert.equal(requestCount(), 0, '点「只选可生成」不创建生成请求');

  // 真实供应商：选配音音色（沿用数据根里已配置的供应商与 Key）。
  const provider = page.getByLabel('公式配音供应商', { exact: true });
  if (!(await provider.inputValue())) {
    const options = await provider.locator('option:not([disabled])').evaluateAll(items =>
      items.map(item => item.value).filter(Boolean));
    assert(options.length, '没有已配置的配音供应商');
    await provider.selectOption(options[0]);
  }
  await expect(page.getByLabel('公式配音音色', { exact: true })).toBeVisible({ timeout: 15_000 });
  const voice = await page.getByLabel('公式配音音色', { exact: true }).inputValue();
  console.log(`使用配音供应商 ${await provider.inputValue()} · 音色 ${voice}`);

  const generateButton = page.getByRole('button', { name: '生成', exact: true });
  await expect(generateButton).toBeEnabled({ timeout: 30_000 });
  const startedAt = new Date().toISOString();
  await generateButton.click();
  await expect(page.getByText(/已开始制作/).first()).toBeVisible({ timeout: 120_000 });
  await expect.poll(requestCount, { timeout: 60_000 }).toBe(1);
  const outputs = generationOutputs();
  assert.deepEqual(outputs.map(output => `${output.scriptNumber}#${output.copyIndex}`), ['4#1'],
    `应只为脚本 04 开工，实际 ${JSON.stringify(outputs)}`);
  await page.screenshot({ path: path.join(evidence, '04-generated.png'), fullPage: true });
  console.log(`生成请求已建立（${startedAt}），成片 ${outputs.map(o => `${o.scriptNumber}#${o.copyIndex}`).join(',')}`);

  // 观察真实制作是否真的开始推进（不要求跑完出片）。
  const timeline = [];
  const waitDeadline = Date.now() + 8 * 60_000;
  let last = '';
  while (Date.now() < waitDeadline) {
    const snapshot = taskSnapshot();
    const key = JSON.stringify(snapshot);
    if (key !== last) {
      last = key;
      timeline.push({ at: new Date().toISOString(), tasks: snapshot });
      console.log('任务：', snapshot.map(item => `${item.workType}/${item.status}×${item.n}`).join(' '));
    }
    const failed = snapshot.some(item => item.status === 'failed');
    const succeeded = snapshot.filter(item => item.status === 'succeeded').reduce((sum, item) => sum + item.n, 0);
    if (failed || succeeded >= 3) break;
    await new Promise(resolve => setTimeout(resolve, 10_000));
  }

  // 重复点击/刷新不重复开工。
  assert.equal(requestCount(), 1, '只有一个生成请求');
  assert.equal(generationOutputs().length, 1, '只有一条成片');
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 90_000 });
  await expect(page.getByTestId('material-readiness')).toBeVisible({ timeout: 60_000 });
  assert.equal(requestCount(), 1, '刷新后仍只有一个生成请求');
  assert.equal(generationOutputs().length, 1, '刷新后仍只有一条成片');
  assert.deepEqual(pageErrors, []);

  fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify({
    passedAt: new Date().toISOString(), dataRoot, projectId: PROJECT_ID, batchId: BATCH_ID,
    provider: await provider.inputValue(), voice,
    requests: requestCount(),
    outputs: generationOutputs().map(output => `${output.scriptNumber}#${output.copyIndex}`),
    tasks: taskSnapshot(),
    timeline,
    screenshots: fs.readdirSync(evidence).filter(name => name.endsWith('.png')).sort(),
  }, null, 2));
  console.log('batch3 generate e2e (real providers): 10 selected → only-ready keeps 04 → one request for 4#1');
} catch (error) {
  if (page) {
    fs.writeFileSync(path.join(evidence, 'failure.txt'), `${error?.stack ?? error}\n\n--- server ---\n${logs.slice(-4000)}`);
    await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {});
  }
  throw error;
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server && server.exitCode === null) {
    server.kill('SIGTERM');
    await new Promise(resolve => {
      const timer = setTimeout(() => { server.kill('SIGKILL'); resolve(); }, 20_000);
      server.once('exit', () => { clearTimeout(timer); resolve(); });
    });
  }
  // 副本留着便于复查本次真实调用；不自动删。
  console.log(`副本保留在：${dataRoot}`);
}
