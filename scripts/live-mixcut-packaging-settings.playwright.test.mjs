// Run: node scripts/live-mixcut-packaging-settings.playwright.test.mjs
// Real generation-settings components and parser; in-memory HTTP fixture, no user data or providers.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { chromium, expect } from '@playwright/test';
import { parseFormulaSettings } from '../lib/live-mixcut/formula/settings.ts';
const root = process.cwd();
const modules = new Map();
const styles = [];
function bundle(filename) {
  if (modules.has(filename)) return modules.get(filename).id;
  const entry = { id: modules.size, source: '', deps: {} };
  modules.set(filename, entry);
  const raw = fs.readFileSync(filename, 'utf8');
  if (filename.endsWith('.css')) {
    styles.push(raw.replace(/:global\(([^)]+)\)/g, '$1'));
    entry.source = 'module.exports = ' + JSON.stringify(Object.fromEntries(
      [...raw.matchAll(/\.([a-zA-Z_][\w-]*)/g)].map(match => [match[1], match[1]]),
    ));
    return entry.id;
  }
  entry.source = /\.tsx?$/.test(filename) ? ts.transpileModule(raw, {
    fileName: filename,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText : raw;
  const require = createRequire(filename);
  for (const [, request] of entry.source.matchAll(/require\(["']([^"']+)["']\)/g)) {
    const local = request.startsWith('@/') ? path.join(root, request.slice(2))
      : request.startsWith('.') ? path.resolve(path.dirname(filename), request) : null;
    const resolved = local && ['', '.ts', '.tsx', '.js'].map(ext => local + ext).find(p => fs.existsSync(p) && fs.statSync(p).isFile());
    entry.deps[request] = bundle(resolved || require.resolve(request));
  }
  return entry.id;
}


const panelId = bundle(path.join(root, 'components/live-mixcut/formula/FormulaGenerationSettings.tsx'));
const require = createRequire(import.meta.url);
const reactId = bundle(require.resolve('react'));
const domId = bundle(require.resolve('react-dom/client'));
const script = `
const process={env:{NODE_ENV:'production'}};
const modules={${[...modules.values()].map(m=>`${m.id}:[function(require,module,exports){${m.source}\n},${JSON.stringify(m.deps)}]`).join(',')}};
const cache={};function load(id){if(cache[id])return cache[id].exports;const m=cache[id]={exports:{}};const [fn,deps]=modules[id];fn(r=>load(deps[r]),m,m.exports);return m.exports;}
const React=load(${reactId});
load(${domId}).createRoot(document.getElementById('root')).render(React.createElement(load(${panelId}).default,{projectId:'p',batchId:'b',inputRevision:1,pendingImport:false,disabled:false,onEdit:()=>{},onGenerated:async()=>{}}));
`;
const templates = ['poster','journal','minimal','variety'].map((name, i) => ({ id: `overlay-${name}`, name: `f${i + 1} 模板` }));
let saved = null;
let settingsReads = 0;
const requests = [];
// s1 的两段口播分别缺有效片段和可用台词，s2 的素材齐备。
// 生成设置只能通过「只选可生成的 N 条」在本地缩小勾选（工单 06），
// 因此需要一条可生成 + 一条有缺口，才能验证缺口提示随勾选即时更新。
const scripts = [
  { key: 's1', scriptNumber: '1', platform: '抖音', codes: ['M73', 'M54'], bodyText: '测试文案', targetDurationSec: 10, shotCount: 2, source: { sheet: '脚本', row: 2 } },
  { key: 's2', scriptNumber: '2', platform: '抖音', codes: ['G2'], bodyText: '第二条测试文案', targetDurationSec: 10, shotCount: 1, source: { sheet: '脚本', row: 3 } },
];
const timestampReason = '原声时间戳超出画面时长';
const countdownReason = '只识别到倒数，没有可用台词';
const view = () => ({ inputRevision: 1, scriptsSessionId: 'scripts', scripts,
  hasPendingScripts: false, editable: true, stale: false, saved, tracks: [], productionOptions: { voices: [], templates, coverPresets: [] },
  materialAnalysis: { missingByCode: { M73: 1 }, reasonsByCode: { M73: [timestampReason] } },
  voiceoverSpeech: { missingByCode: { M54: 1 }, reasonsByCode: { M54: [countdownReason] } } });
const readiness = keys => {
  const chosen = keys.length ? keys : scripts.map(item => item.key);
  const entries = chosen.map(key => {
    const base = scripts.find(item => item.key === key);
    const blocked = key === 's1';
    return { key, scriptNumber: base.scriptNumber, platform: base.platform, state: blocked ? 'blocked' : 'ready',
      gaps: blocked ? [['M73', timestampReason], ['M54', countdownReason]].map(([code, reason]) => ({
        code, kind: 'speech_pending', label: '口播原声待处理', reasons: [reason],
        assetIds: [`asset-${code}`], sourceNames: [`${code}.mp4`],
      })) : [],
      scriptReasons: [], copies: saved?.settings.selections.find(item => item.key === key)?.copies ?? 1 };
  });
  const ready = entries.filter(entry => entry.state === 'ready');
  return { inputRevision: 1, scriptsSessionId: 'scripts', editable: true, selectionSaved: Boolean(saved), selected: chosen, scripts: entries,
    counts: { selected: entries.length, selectedCopies: entries.reduce((total, entry) => total + entry.copies, 0),
      ready: ready.length, blocked: entries.length - ready.length },
    missingSources: entries.some(entry => entry.state === 'blocked') ? 2 : 0,
    affectedScripts: entries.filter(entry => entry.state === 'blocked').length, globalIssues: [] };
};
const server = http.createServer(async (req, res) => {
  try {
    if (req.url.includes('/formula/settings?')) {
      if (req.method === 'GET') settingsReads += 1;
      if (req.method === 'PUT') {
        let raw = ''; for await (const chunk of req) raw += chunk;
        const body = JSON.parse(raw); requests.push(body.settings.production.packaging);
        const settings = parseFormulaSettings(body.settings, ['s1', 's2']);
        saved = { id: 'settings', revision: (saved?.revision ?? 0) + 1, scriptsSessionId: 'scripts', settings,
          totalCopies: settings.selections.reduce((total, item) => total + item.copies, 0), createdAt: 'fixture' };
      }
      res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(view()));
    } else if (req.url.includes('/formula/script-readiness?')) {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (req.method === 'POST') {
        let raw = ''; for await (const chunk of req) raw += chunk;
        const body = JSON.parse(raw);
        const kept = body.selected.filter(key => key !== 's1');
        const removed = body.selected.filter(key => key === 's1');
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ kept, removed, message: `已只勾选可生成的 ${kept.length} 条，保留原份数与设置；还没有开始制作。` }));
      } else {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(readiness(url.searchParams.getAll('key'))));
      }
    } else if (req.url === '/bundle.js') {
      res.setHeader('Content-Type', 'text/javascript'); res.end(script);
    } else {
      res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end('<!doctype html><meta charset="utf-8"><div id="root"></div><script src="/bundle.js"></script>');
    }
  } catch (error) { res.statusCode = 400; res.end(JSON.stringify({ message: error.message })); }
});
let browser;
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const random = page.getByRole('radio', { name: '随机分配包装', exact: true });
  const save = page.getByRole('button', { name: '保存生成设置', exact: true });
  const checkSaved = async count => {
    await save.click();
    await expect(page.getByText('设置已保存，尚未开始制作。', { exact: true })).toBeVisible();
    await expect(random).toBeChecked();
    assert.equal(saved.settings.production.packaging.mode, 'random');
    assert.equal(saved.settings.production.packaging.templateIds.length, count);
    await page.getByRole('button', { name: '重新读取设置', exact: true }).click();
    await expect(save).toBeEnabled();
    await expect(random).toBeChecked();
  };
  await random.check();
  for (const template of templates) await expect(page.getByRole('checkbox', { name: template.name, exact: true })).toBeChecked();
  await checkSaved(4);
  await page.getByRole('checkbox', { name: 'f4 模板', exact: true }).uncheck();
  await page.getByRole('checkbox', { name: 'f3 模板', exact: true }).uncheck();
  await checkSaved(2);
  await page.getByRole('checkbox', { name: 'f2 模板', exact: true }).uncheck();
  await checkSaved(1);
  await page.reload();
  await expect(random).toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'f1 模板', exact: true })).toBeChecked();
  await page.getByRole('checkbox', { name: 'f1 模板', exact: true }).uncheck();
  await expect(save).toBeDisabled();
  await page.getByRole('radio', { name: '不加包装', exact: true }).check();
  await save.click();
  await expect(page.getByText('设置已保存，尚未开始制作。', { exact: true })).toBeVisible();
  assert.deepEqual(saved.settings.production.packaging, { mode: 'none', templateIds: [] });
  await random.check();
  await checkSaved(4);
  await page.getByRole('radio', { name: '整批统一包装', exact: true }).check();
  await page.getByRole('radio', { name: 'f3 模板', exact: true }).check();
  await save.click();
  await expect(page.getByText('设置已保存，尚未开始制作。', { exact: true })).toBeVisible();
  assert.deepEqual(saved.settings.production.packaging, { mode: 'uniform', templateIds: ['overlay-minimal'] });
  const analysisGap = page.getByText(`M73 · ${timestampReason}。`, { exact: true });
  const speechGap = page.getByText(`M54 · ${countdownReason}。`, { exact: true });
  await expect(analysisGap).toBeVisible();
  await expect(speechGap).toBeVisible();
  const blockedScript = page.getByTestId('settings-blocked-script');
  await expect(blockedScript.getByText(`M73 · ${timestampReason}`, { exact: true })).toBeVisible();
  await expect(blockedScript.getByText(`M54 · ${countdownReason}`, { exact: true })).toBeVisible();
  const readsBeforeSelection = settingsReads;
  // 生成设置里没有逐条复选框：勾选只在审脚本表里改，这里的本地入口是
  // 「只选可生成的 N 条」（工单 06），它只缩小勾选、不重读已存设置。
  await page.getByTestId('settings-only-ready').click();
  await expect(page.getByTestId('settings-selection-summary')).toContainText('已选 1 条脚本');
  await expect(analysisGap).toHaveCount(0);
  await expect(speechGap).toHaveCount(0);
  assert.equal(settingsReads, readsBeforeSelection, '本地缩小勾选时，两个缺口提示都在本地即时更新');
  assert.equal(requests.length, 6);
  assert.deepEqual(errors, []);
  console.log('PASS 随机默认全选；保存/读取/刷新保留四选/两选/单选；空候选禁存；关闭与统一模式正常');
} finally {
  if (browser) await browser.close();
  await new Promise(resolve => server.close(resolve));
}
