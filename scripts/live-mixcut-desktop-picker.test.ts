import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { pathToFileURL } from 'node:url';

const { register } = module;
const registerHooks = (module as unknown as {
  registerHooks?: (hooks: {
    resolve: (
      specifier: string,
      context: unknown,
      next: (specifier: string, context: unknown) => { url: string; shortCircuit?: boolean },
    ) => { url: string; shortCircuit?: boolean };
  }) => { deregister(): void };
}).registerHooks;
if (!registerHooks) throw new Error('原生选择器测试需要 Node.js 22.15+ 的 module.registerHooks');

register('./typescript-extension-loader.mjs', import.meta.url);

/**
 * Desktop native pickers: the real main-process IPC handlers own path
 * collection, cancellation, progress/stop, item failure, frozen-batch refusal
 * and no-copy registration. Electron dialogs are stubbed; files, SQLite and the
 * desktop import route are real.
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-picker-data-'));
const mediaRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-picker-media-'));
const secret = '{{SECRET_pick4r01}}';
const previousRoot = process.env.CREATIVE_STUDIO_DATA_ROOT;
const previousLiveRoot = process.env.LIVE_MIXCUT_DATA_ROOT;
const previousDesktop = process.env.CREATIVE_STUDIO_DESKTOP;
const previousSecret = process.env.CREATIVE_STUDIO_DESKTOP_SECRET;
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DESKTOP = '1';
process.env.CREATIVE_STUDIO_DESKTOP_SECRET = secret;

const { NextRequest } = await import('next/server.js');
const projectRoutes = await import('../app/api/live-mixcut/projects/route.ts');
const linkedRoutes = await import('../app/api/desktop/import-linked/route.ts');
const { runFfmpeg } = await import('../lib/ffmpeg.ts');
const { closeDb, getDb } = await import('../lib/db.ts');
const { createBatchProduction, createBatchProductionVersion, updateBatchProductionStatus } = await import('../lib/live-mixcut/versions.ts');
const { getFormulaMaterialIndex } = await import('../lib/live-mixcut/formula/material-bindings.ts');
const { listAssetSources } = await import('../lib/live-mixcut/media-catalog.ts');
const contract = await import('../desktop/import-contract.ts');

const registered = new Map<string, (...args: unknown[]) => unknown>();
const ipcMain = {
  handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
    registered.set(channel, (event: unknown, ...args: unknown[]) =>
      handler(event, ...args));
  },
  removeHandler: (channel: string) => { registered.delete(channel); },
};
const nextDialogSelection: { canceled: boolean; filePaths: string[] } = { canceled: true, filePaths: [] };
const dialogCalls: Array<{ title?: string; properties?: string[] }> = [];
let currentOrigin = '';
const stubWebContents: Record<string, unknown> = {
  getURL: () => `${currentOrigin}/live-mixcut/${projectIdForWorkbench || 'project-1'}`,
  send: () => {},
  on: () => {},
  setWindowOpenHandler: () => {},
};
stubWebContents.mainFrame = {
  get url() { return `${currentOrigin}/live-mixcut/${projectIdForWorkbench || 'project-1'}`; },
  get webContents() { return stubWebContents; },
};
const electronStubPath = path.join(root, 'electron-stub.mjs');
fs.writeFileSync(electronStubPath, `
  export const ipcMain = globalThis.__desktopPickerIpcMain;
  export const app = { getVersion: () => 'test' };
  export const nativeTheme = {};
  export const dialog = { showOpenDialog: async (_window, options) => {
    globalThis.__desktopPickerDialogs.push(options);
    return globalThis.__desktopPickerSelection;
  } };
  export const shell = { openPath: async () => '', showItemInFolder: () => {} };
  export class BrowserWindow {
    constructor() {}
    on() {}
    once() {}
    loadURL() {}
    isDestroyed() { return false; }
    show() {}
    webContents = globalThis.__desktopPickerWebContents;
  }
`);
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'electron') {
      return {
        url: pathToFileURL(electronStubPath).href,
        shortCircuit: true,
      };
    }
    return next(specifier, context);
  },
});
Object.assign(globalThis, {
  __desktopPickerIpcMain: ipcMain,
  __desktopPickerSelection: nextDialogSelection,
  __desktopPickerDialogs: dialogCalls,
  __desktopPickerWebContents: stubWebContents,
});

// Exercise the checked-out IPC handlers even on a clean checkout or after a branch switch.
const { createWindow } = await import('../desktop/window.ts');
hook.deregister();

interface PickerResult {
  requestId: string;
  total: number;
  imported: number;
  skipped: number;
  failed: Array<{ index: number; name: string; message: string }>;
  assetIds?: string[];
}
interface Project { id: string; batchId: string }

const desktopWindow: ReturnType<typeof createWindow> = createWindow({
  origin: 'http://127.0.0.1:4317',
  preloadPath: 'preload.js',
  service: { origin: 'http://127.0.0.1:4317' },
  desktopSecret: secret,
  dataRoot: root,
  isQuitRequested: () => false,
  setIpcHandlerRemover: () => {},
  clearIpcHandlers: () => {},
  onWindowClosed: () => {},
  shutdown: async () => {},
} as never);

async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const handler = registered.get(channel);
  assert(handler, `IPC channel not registered: ${channel}`);
  return await handler({ senderFrame: desktopWindow!.webContents.mainFrame }, ...args) as T;
}

let project: Project;
let projectIdForWorkbench = '';
const originalFetch = globalThis.fetch;
let externalFetchCalls = 0;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = typeof input === 'string' ? new URL(input) : input instanceof URL ? input : new URL(input.url);
  if (url.origin === currentOrigin && url.pathname === '/api/desktop/import-linked') {
    const response = await linkedRoutes.POST(new NextRequest(url.href, {
      method: init?.method,
      headers: init?.headers,
      body: init?.body,
      signal: init?.signal ?? undefined,
    }));
    return response;
  }
  externalFetchCalls += 1;
  return originalFetch(input, init);
}) as typeof fetch;

async function readJson(response: Response): Promise<Record<string, unknown>> {
  return await response.json() as Record<string, unknown>;
}

async function video(filePath: string, color: string): Promise<string> {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  await runFfmpeg(['-f', 'lavfi', '-i', `color=${color}:s=64x64:r=24:d=0.6`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', filePath]);
  return filePath;
}

function snapshotDirectory(directory: string): Array<{ relative: string; size: number }> {
  const rows: Array<{ relative: string; size: number }> = [];
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const absolute = path.join(current, entry.name);
      const relative = path.relative(directory, absolute);
      if (entry.isDirectory()) walk(absolute);
      else rows.push({ relative, size: fs.lstatSync(absolute).size });
    }
  };
  walk(directory);
  return rows;
}

function bindings(batchId = project.batchId) {
  return getFormulaMaterialIndex(getDb(), project.id, batchId).bindings;
}

try {
  project = (await readJson(await projectRoutes.POST(new NextRequest('http://localhost/api/live-mixcut/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ storeCode: 'K店', productCode: 'PICKER01', editorName: '技术验收' }),
  })))).project as unknown as Project;
  projectIdForWorkbench = project.id;
  currentOrigin = 'http://127.0.0.1:4317';
  project.batchId = createBatchProduction(getDb(), project.id, '原生选择器', undefined, { planningMode: 'formula' });

  // 1. File picker cancellation leaves bindings untouched and calls no HTTP.
  Object.assign(globalThis, { __desktopPickerSelection: { canceled: true, filePaths: [] } });
  const cancelledFiles = await invoke<PickerResult>('desktop:choose-media-files', { batchId: project.batchId });
  assert.equal(cancelledFiles.total, 0);
  assert.equal(externalFetchCalls, 0, '取消文件选择不发起外部请求');
  assert.equal(bindings().length, 0);
  assert(desktopWindow);

  // 2. Folder picker walks subdirectories and skips proxies/partial files.
  const folder = path.join(mediaRoot, 'camera');
  await video(path.join(folder, 'top.mp4'), 'red');
  await video(path.join(folder, 'sub', 'nested.mp4'), 'blue');
  await video(path.join(folder, 'proxy', 'top_proxy.mp4'), 'green');
  await video(path.join(folder, 'sub', 'nested_proxy-abcd1234.mp4'), 'yellow');
  await fs.promises.writeFile(path.join(folder, 'partial.part.mp4'), 'partial');
  await video(path.join(folder, 'unfinished_proxy.mp4'), 'white');
  const beforeFolder = snapshotDirectory(folder);
  Object.assign(globalThis, { __desktopPickerSelection: { canceled: false, filePaths: [folder] } });
  const folderResult = await invoke<PickerResult | null>('desktop:choose-folder', { batchId: project.batchId });
  assert.equal(folderResult?.total, 2, '文件夹包含子目录，排除代理和未完成文件');
  assert.equal(folderResult?.imported, 2);
  assert.equal(folderResult?.failed.length, 0);
  assert.deepEqual(bindings().map(item => item.sourcePath).sort(), ['nested.mp4', 'top.mp4']);
  assert.deepEqual(snapshotDirectory(folder), beforeFolder, '文件夹选择不写入原片目录');
  assert.equal(bindings().every(item => listAssetSources(getDb(), item.assetId).every(source => source.sourceKind === 'linked')), true);
  assert.equal(fs.existsSync(path.join(root, 'storage', 'live-mixcut', 'media', project.id)), false, '不复制托管副本');

  // 3. Native file picker retains large-file registration.
  const largePath = path.join(mediaRoot, 'large.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30',
    '-vf', 'noise=alls=100:allf=t+u', '-t', '8',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '0', '-pix_fmt', 'yuv420p', '-y', largePath]);
  assert(fs.statSync(largePath).size > 256 * 1024 * 1024);
  const largeHash = fs.readFileSync(largePath);
  Object.assign(globalThis, { __desktopPickerSelection: { canceled: false, filePaths: [largePath] } });
  const largeResult = await invoke<PickerResult>('desktop:choose-media-files', { batchId: project.batchId });
  assert.equal(largeResult.imported, 1);
  assert.equal(fs.readFileSync(largePath).equals(largeHash), true, '原生选择不修改大文件');
  assert.equal(fs.existsSync(path.join(root, 'storage', 'live-mixcut', 'media', project.id)), false, '大文件不复制');

  // 4. One bad item is reported without blocking later items; retry skips existing.
  const badPath = path.join(mediaRoot, 'bad.mp4');
  fs.writeFileSync(badPath, '');
  const goodPath = await video(path.join(mediaRoot, 'good.mp4'), 'cyan');
  Object.assign(globalThis, { __desktopPickerSelection: { canceled: false, filePaths: [badPath, goodPath] } });
  const mixedResult = await invoke<PickerResult>('desktop:choose-media-files', { batchId: project.batchId });
  assert.equal(mixedResult.total, 2);
  assert.equal(mixedResult.imported, 1, '坏文件不阻止后续原片登记');
  assert.equal(mixedResult.failed.length, 1);
  assert.deepEqual(mixedResult.failed.map(item => item.name), ['bad.mp4']);
  assert.match(mixedResult.failed[0].message, /空/);
  const beforeRetry = bindings().length;
  // Re-selecting a completed item reports it as already present instead of duplicating it.
  Object.assign(globalThis, { __desktopPickerSelection: { canceled: false, filePaths: [goodPath] } });
  const retryResult = await invoke<PickerResult>('desktop:choose-media-files', { batchId: project.batchId });
  assert.equal(retryResult.imported, 0, '重试不会重复新增已存在条目');
  assert.equal(retryResult.skipped, 1, '已存在原片回执计入跳过');
  assert.equal(bindings().length, beforeRetry);

  // 5. Stopping keeps completed items and explicitly reports the remainder as cancelled.
  const slowA = await video(path.join(mediaRoot, 'slow-a.mp4'), 'magenta');
  const slowB = await video(path.join(mediaRoot, 'slow-b.mp4'), 'orange');
  const cancelController = new AbortController();
  const cancelledRun = await contract.runLinkedImportBatch({
    requestId: 'cancel-request', filePaths: [slowA, slowB], signal: cancelController.signal,
    post: async (_filePath, index, signal) => {
      if (index === 0) return { imported: 1, skipped: 0, failed: [] };
      await new Promise<void>((resolve, reject) => {
        signal.addEventListener('abort', () => { reject(new Error('aborted')); }, { once: true });
        cancelController.abort();
        resolve();
      });
      return { imported: 1, skipped: 0, failed: [] };
    },
  });
  assert.equal(cancelledRun.imported, 1, '停止保留已完成的原片');
  assert.equal(cancelledRun.failed.length, 1, '停止后不再继续后续条目');
  assert.equal(cancelledRun.failed[0].message, contract.LINKED_IMPORT_CANCELLED_MESSAGE);

  // 6. Frozen batches stay locked through the native picker as well as the route.
  const frozenBatch = createBatchProduction(getDb(), project.id, '冻结批次', undefined, { planningMode: 'formula' });
  createBatchProductionVersion(getDb(), frozenBatch, { copyCount: 1 });
  updateBatchProductionStatus(getDb(), project.id, frozenBatch, 'running');
  const frozenVideo = await video(path.join(mediaRoot, 'frozen.mp4'), 'purple');
  Object.assign(globalThis, { __desktopPickerSelection: { canceled: false, filePaths: [frozenVideo] } });
  const frozenResult = await invoke<PickerResult>('desktop:choose-media-files', { batchId: frozenBatch });
  assert.equal(frozenResult.failed.length, 1, '冻结批次应拒绝登记');
  assert.match(frozenResult.failed[0].message, /冻结/);

  // 7. Renderer can never supply absolute paths through the native context.
  assert.throws(() => contract.normalizeLinkedImportContext({ filePath: 'C:\\secret\\a.mp4' }), /filePath/);
  assert.equal(externalFetchCalls, 0, '原生选择测试不调用外部模型服务');
  closeDb();
  console.log('desktop-picker: 取消、子目录/代理排除、大文件不复制、逐条失败、停止、冻结批次拒绝通过');
} finally {
  globalThis.fetch = originalFetch;
  closeDb();
  if (previousLiveRoot === undefined) delete process.env.LIVE_MIXCUT_DATA_ROOT;
  else process.env.LIVE_MIXCUT_DATA_ROOT = previousLiveRoot;
  if (previousRoot === undefined) delete process.env.CREATIVE_STUDIO_DATA_ROOT;
  else process.env.CREATIVE_STUDIO_DATA_ROOT = previousRoot;
  if (previousDesktop === undefined) delete process.env.CREATIVE_STUDIO_DESKTOP;
  else process.env.CREATIVE_STUDIO_DESKTOP = previousDesktop;
  if (previousSecret === undefined) delete process.env.CREATIVE_STUDIO_DESKTOP_SECRET;
  else process.env.CREATIVE_STUDIO_DESKTOP_SECRET = previousSecret;
  fs.rmSync(mediaRoot, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
}
