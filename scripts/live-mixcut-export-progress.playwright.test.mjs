// Real task panel and export step, deterministic render worker responses.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { chromium, expect } from '@playwright/test';
import { packagedChromium } from './live-mixcut-playwright-runtime.mjs';

const require = createRequire(import.meta.url);
const sources = {
  react: 'react/cjs/react.production.js',
  'react/jsx-runtime': 'react/cjs/react-jsx-runtime.production.js',
  'react-dom': 'react-dom/cjs/react-dom.production.js',
  'react-dom/client': 'react-dom/cjs/react-dom-client.production.js',
  scheduler: 'scheduler/cjs/scheduler.production.js',
};
const files = Object.fromEntries(Object.entries(sources).map(([name, file]) =>
  [name, fs.readFileSync(require.resolve('./../node_modules/' + file), 'utf8')]));
for (const [name, file] of Object.entries({
  Panel: 'components/live-mixcut/LiveMixcutTaskPanel.tsx',
  './BatchStepExport': 'components/live-mixcut/BatchStepExport.tsx',
  '@/components/packaging/request-packaging-export': 'components/packaging/request-packaging-export.ts',
  '@/lib/live-mixcut/export-paths': 'lib/live-mixcut/export-paths.ts',
  '@/lib/media-core/audio-contract': 'lib/media-core/audio-contract.ts',
  '@/lib/live-mixcut/progress-summary': 'lib/live-mixcut/progress-summary.ts',
})) {
  files[name] = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    fileName: file, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
}
const browser = await chromium.launch({ executablePath: packagedChromium, headless: true });
try {
  const page = await browser.newPage();
  page.on('pageerror', error => console.error(error));
  const batch = { id: 'b', name: 'batch', status: 'completed', controlState: 'running', currentVersionId: null };
  let state = 'idle', polls = 0, heavy = 0, posts = 0;
  const ids = ['1', '2', '3'];
  const tasks = () => ids.map((id, index) => {
    const status = state === 'running' && index ? 'queued' : state;
    return { id, status, workType: 'render', targetKind: 'output_version', expectedState: 'running', attemptCount: 1,
      attempts: [{ attemptNumber: 1, status, startedAt: new Date().toISOString(),
        progressJson: { phase: 'rendering', percent: 0.42, description: '编码视频', completed: 4.2, total: 10 } }] };
  });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url()), path = url.pathname;
    const reply = json => route.fulfill({ json });
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' });
    if (path.endsWith('/projects/p')) return reply({ project: { id: 'p', name: 'test', productName: 'test', batchId: 'b' } });
    if (path.endsWith('/exports')) {
      posts++;
      const ready = state === 'succeeded';
      state = ready ? 'published' : 'running';
      return reply({ pending: ready ? 0 : 3, failed: 0, skipped: 0, published: ready ? 3 : 0,
        items: ids.map(planId => ({ planId, status: ready ? 'published' : 'render_queued' })) });
    }
    if (path.endsWith('/tasks') && url.searchParams.get('scope') === 'export') {
      polls++;
      if (polls === 2) return route.fulfill({ status: 503, json: {} });
      return reply({ batch, tasks: tasks() });
    }
    if (polls && state === 'running') heavy++;
    if (path.endsWith('/batches')) return reply({ batches: [batch] });
    if (path.endsWith('/tasks')) return reply({ batch, tasks: [] });
    if (path.endsWith('/workspace')) return reply({ batch, counts: { total: 3, needsAttention: 0 },
      cards: tasks().map(task => ({ seq: Number(task.id), planId: task.id, approved: true, reviewable: true,
        exportEligible: true, fullRenderTask: state === 'idle' ? null : task,
        exportStatus: state === 'running' ? 'rendering' : state === 'published' ? 'exported'
          : state === 'failed' ? 'failed' : 'not_exported' })) });
    return reply({});
  });
  await page.goto('http://localhost/');
  await page.evaluate(sources => {
    const load = name => {
      if (cache[name]) return cache[name];
      if (!sources[name]) return () => null;
      const entry = { exports: {} };
      cache[name] = entry.exports;
      new Function('require', 'exports', 'module', sources[name])(load, entry.exports, entry);
      return cache[name] = entry.exports;
    };
    const cache = { '@/components/ui/Icon': { Icon: () => null }, '@/components/mixcut/MixcutShell': props => React.createElement('div', null,
      React.createElement('button', { disabled: props.stepDisabled(3), onClick: () => props.onStepSelect(3) }, '打开导出'),
      props.main()) };
    const React = load('react');
    load('react-dom/client').createRoot(document.getElementById('root')).render(
      React.createElement(load('Panel').default, { projectId: 'p' }));
  }, files);
  const button = name => page.getByRole('button', { name, exact: true });
  await button('打开导出').click({ timeout: 15000 });
  await button('全选可导出（3）').click();
  await button('正式导出选中项（3）').evaluate(button => { button.click(); button.click(); });
  await expect(page.getByText(/编码视频.*42%/)).toBeVisible();
  await expect(page.getByText('排队中', { exact: true })).toHaveCount(2);
  await expect(button('导出中…')).toBeDisabled();
  await expect(page.getByRole('checkbox').first()).toBeDisabled();
  await expect(page.getByText(/导出结果：成功 0 条/)).toHaveCount(0);
  await expect(page.getByText(/暂时无法刷新导出进度/)).toBeVisible();
  await expect.poll(() => polls, { timeout: 10000 }).toBeGreaterThanOrEqual(4);
  assert.equal(heavy, 0);
  assert.equal(posts, 1);
  state = 'succeeded';
  await expect(page.getByText('已导出 3 条', { exact: true })).toBeVisible();
  assert.equal(posts, 2);
  await button('全选可导出（3）').click();
  await button('正式导出选中项（3）').click();
  await expect(button('导出中…')).toBeDisabled();
  state = 'failed';
  await expect(button('重试导出').first()).toBeEnabled();
  assert.equal(posts, 3);
  console.log('Export polling, progress, lock, transient failure recovery, auto-publication and retry controls passed');
} finally {
  await browser.close();
}
