import { app, dialog, shell, BrowserWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { extname, isAbsolute, join, parse, relative, resolve } from 'node:path';

import { CHANNELS, registerIpcHandlers, sameOrigin, type DesktopIpcHandlers } from './ipc';
import {
  buildLinkedImportRequestBody,
  parseLinkedImportResponse,
  runLinkedImportBatch,
  type LinkedImportContext,
  type LinkedImportProgress,
  type LinkedImportResult,
} from './import-contract';
import { projectIdFromWorkbenchUrl } from './project-context';
import type { DesktopService } from './service-spawn';
import { applyThemePreference } from './theme';

const LINKED_MEDIA_EXTENSIONS = new Set(['.mp4', '.mov', '.avi', '.webm']);
const MAX_LINKED_IMPORT_FILES = 500;
/** 工作台预览代理目录与文件名；重新扫描素材文件夹时必须跳过。 */
const PREVIEW_PROXY_DIRECTORY = 'proxy';
const PREVIEW_PROXY_SUFFIX = '_proxy';

function isPreviewProxyFile(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower.endsWith('.part.mp4')) return true;
  const parsed = parse(lower);
  return parsed.ext === '.mp4'
    && new RegExp(`^.*${PREVIEW_PROXY_SUFFIX}(-[0-9a-f]{8})?$`).test(parsed.name);
}

interface RelocateLinkedSourceResponse {
  relocated: boolean;
}

// Everything the window needs from the shell process. Window creation and the
// native integration live here; the shell owns service/secret/dataRoot state
// and hands it over as a snapshot plus callbacks, so this module never
// reaches back into main.ts.
export interface DesktopWindowHost {
  readonly origin: string;
  readonly preloadPath: string;
  readonly service: DesktopService;
  readonly desktopSecret: string;
  readonly dataRoot: string;
  isQuitRequested(): boolean;
  setIpcHandlerRemover(remover: (() => void) | null): void;
  clearIpcHandlers(): void;
  onWindowClosed(): void;
  shutdown(): Promise<void>;
}

function isRelocateLinkedSourceResponse(value: unknown): value is RelocateLinkedSourceResponse {
  return Boolean(
    value
    && typeof value === 'object'
    && typeof (value as { relocated?: unknown }).relocated === 'boolean',
  );
}

async function collectFolderMediaFiles(directory: string): Promise<string[]> {
  const files: string[] = [];
  const walk = async (currentDirectory: string): Promise<void> => {
    const entries = await readdir(currentDirectory, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === '.' || entry.name === '..' || entry.isSymbolicLink()) {
        continue;
      }
      const absolutePath = join(currentDirectory, entry.name);
      if (entry.isDirectory()) {
        // 工作台生成的代理目录不是正式素材来源，重新扫描时整目录跳过。
        if (entry.name.toLowerCase() === PREVIEW_PROXY_DIRECTORY) continue;
        await walk(absolutePath);
      } else if (entry.isFile() && LINKED_MEDIA_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
        if (isPreviewProxyFile(entry.name)) continue;
        files.push(absolutePath);
        if (files.length > MAX_LINKED_IMPORT_FILES) return;
      }
    }
  };
  await walk(resolve(directory));
  if (files.length > MAX_LINKED_IMPORT_FILES) {
    throw new Error(`文件夹内视频超过 ${MAX_LINKED_IMPORT_FILES} 条，请分批选择`);
  }
  return files.sort((left, right) => left.localeCompare(right));
}

function sendLinkedImportProgress(
  window: BrowserWindow,
  payload: LinkedImportProgress,
): void {
  if (window.isDestroyed()) return;
  window.webContents.send(CHANNELS.linkedImportProgress, payload);
}

function emptyLinkedImportResult(): LinkedImportResult {
  return { requestId: randomUUID(), total: 0, imported: 0, skipped: 0, failed: [] };
}

/** 运行中的逐条导入；渲染进程用 requestId 请求停止。 */
const activeLinkedImports = new Map<string, AbortController>();

/**
 * 停止一次正在进行的原片登记。主进程按 requestId 中止当前条和后续条目，
 * 已成功的条目保留；返回 false 表示该次导入已结束或不存在。
 */
function cancelLinkedImport(requestId: string): boolean {
  const controller = activeLinkedImports.get(requestId);
  if (!controller) return false;
  controller.abort(new Error('已停止'));
  return true;
}

/**
 * 逐条登记用户原生选择的本机原片。
 *
 * 单条失败不中断同批其他文件；每条请求只带一条路径和可选批次。进度与回执
 * 只把 basename 和状态交给渲染进程，绝对路径留在主进程。
 */
async function postLinkedFiles(
  window: BrowserWindow,
  currentService: DesktopService,
  desktopSecret: string,
  filePaths: string[],
  context?: LinkedImportContext,
): Promise<LinkedImportResult> {
  if (filePaths.length > MAX_LINKED_IMPORT_FILES) {
    throw new Error(`一次最多登记 ${MAX_LINKED_IMPORT_FILES} 个视频，请分批选择`);
  }
  const projectId = projectIdFromWorkbenchUrl(window.webContents.getURL());
  const gapImport = context?.planId && context.batchId
    ? `/api/live-mixcut/batches/${encodeURIComponent(context.batchId)}/outputs/${encodeURIComponent(context.planId)}/import-media?projectId=${encodeURIComponent(projectId)}`
    : null;
  const assetIds = new Set<string>();
  const requestId = randomUUID();
  const controller = new AbortController();
  activeLinkedImports.set(requestId, controller);
  try {
    const result = await runLinkedImportBatch({
      requestId,
      filePaths,
      signal: controller.signal,
      onProgress: payload => sendLinkedImportProgress(window, payload),
      post: async (filePath, _index, signal) => {
        const response = await fetch(currentService.origin + (gapImport ?? '/api/desktop/import-linked'), {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-creative-studio-desktop-secret': desktopSecret,
          },
          body: JSON.stringify(gapImport ? { sourcePath: filePath }
            : buildLinkedImportRequestBody({ projectId, batchId: context?.batchId, filePath })),
          redirect: 'error',
          signal,
        });
        if (!response.ok) {
          const payload: unknown = await response.json().catch(() => null);
          const message = payload && typeof payload === 'object'
            && typeof (payload as { message?: unknown }).message === 'string'
            && (payload as { message: string }).message.length <= 300
            ? (payload as { message: string }).message
            : `原片登记失败（HTTP ${response.status}）`;
          throw new Error(message);
        }
        const payload: unknown = await response.json().catch(() => null);
        const receipt = parseLinkedImportResponse(payload);
        if (gapImport) for (const assetId of receipt.assetIds) assetIds.add(assetId);
        return receipt;
      },
    });
    return gapImport ? { ...result, assetIds: [...assetIds] } : result;
  } finally {
    activeLinkedImports.delete(requestId);
  }
}

async function postRelocatedSource(
  window: BrowserWindow,
  currentService: DesktopService,
  desktopSecret: string,
  assetId: string,
  sourceId: string,
  filePath: string,
): Promise<RelocateLinkedSourceResponse> {
  const projectId = projectIdFromWorkbenchUrl(window.webContents.getURL());
  const response = await fetch(`${currentService.origin}/api/desktop/relocate-linked`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-creative-studio-desktop-secret': desktopSecret,
    },
    body: JSON.stringify({ projectId, assetId, sourceId, filePath }),
    redirect: 'error',
  });
  if (!response.ok) {
    // 回环接口只返回可照做的中文原因（内容不一致/文件不存在等），把原因
    // 带给渲染进程，避免用户只看到裸 HTTP 状态码。绝对路径仍只留在主进程。
    const payload: unknown = await response.json().catch(() => null);
    const message = payload && typeof payload === 'object'
      && typeof (payload as { message?: unknown }).message === 'string'
      && (payload as { message: string }).message.length <= 300
      ? (payload as { message: string }).message
      : `原片重新定位失败（HTTP ${response.status}）`;
    throw new Error(message);
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!isRelocateLinkedSourceResponse(payload)) {
    throw new Error('原片重新定位服务返回了无效结果');
  }
  return payload;
}

function createDesktopIpcHandlers(
  window: BrowserWindow,
  host: DesktopWindowHost,
): DesktopIpcHandlers {
  return {
    platform: () => {
      if (process.platform === 'darwin') {
        return 'macos';
      }
      if (process.platform === 'win32') {
        return 'windows';
      }
      throw new Error(`不支持的桌面平台：${process.platform}`);
    },
    chooseMediaFiles: async (context) => {
      const selection = await dialog.showOpenDialog(window, {
        title: '选择本机原片',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: '视频', extensions: ['mp4', 'mov', 'avi', 'webm'] }],
      });
      if (selection.canceled || selection.filePaths.length === 0) {
        return emptyLinkedImportResult();
      }
      if (selection.filePaths.length > MAX_LINKED_IMPORT_FILES) {
        throw new Error(`一次最多登记 ${MAX_LINKED_IMPORT_FILES} 个视频，请分批选择`);
      }
      return postLinkedFiles(window, host.service, host.desktopSecret, selection.filePaths, context);
    },
    chooseFolder: async (context) => {
      const selection = await dialog.showOpenDialog(window, {
        title: '选择原片文件夹',
        properties: ['openDirectory'],
      });
      if (selection.canceled || selection.filePaths.length === 0) {
        return null;
      }
      let filePaths: string[];
      try {
        filePaths = await collectFolderMediaFiles(selection.filePaths[0]);
      } catch (error: unknown) {
        if (error instanceof Error && error.message.startsWith('文件夹内视频超过')) {
          throw error;
        }
        throw new Error('无法读取所选文件夹');
      }
      if (filePaths.length === 0) {
        return emptyLinkedImportResult();
      }
      return postLinkedFiles(window, host.service, host.desktopSecret, filePaths, context);
    },
    chooseBgmFolder: async () => {
      const selection = await dialog.showOpenDialog(window, {
        title: '选择配乐曲库文件夹',
        properties: ['openDirectory'],
      });
      if (selection.canceled || selection.filePaths.length === 0) {
        return null;
      }
      return selection.filePaths[0] ?? null;
    },
    cancelLinkedImport: (requestId) => cancelLinkedImport(requestId),
    relocateLinkedSource: async (assetId, sourceId) => {
      const selection = await dialog.showOpenDialog(window, {
        title: '重新定位原片',
        properties: ['openFile'],
        filters: [{ name: '视频', extensions: ['mp4', 'mov', 'avi', 'webm'] }],
      });
      const filePath = selection.filePaths[0];
      if (selection.canceled || !filePath) {
        return { relocated: false };
      }
      return postRelocatedSource(
        window,
        host.service,
        host.desktopSecret,
        assetId,
        sourceId,
        filePath,
      );
    },
    getAppVersion: () => app.getVersion(),
    openFolder: async (relativePath) => {
      // 只接受工作台存储目录内的相对路径：拒绝绝对路径、`..` 段与非 storage 前缀，
      // resolve 之后再做一次 containment 断言兜底。
      if (
        typeof relativePath !== 'string'
        || relativePath.length === 0
        || isAbsolute(relativePath)
        || relativePath.split(/[\\/]+/).includes('..')
        || !(relativePath === 'storage' || relativePath.startsWith('storage/') || relativePath.startsWith('storage\\'))
      ) {
        throw new Error('只允许打开工作台存储目录内的文件夹');
      }
      const absolute = resolve(host.dataRoot, relativePath);
      const contained = relative(host.dataRoot, absolute);
      if (contained === '' || contained.startsWith('..') || isAbsolute(contained)) {
        throw new Error('只允许打开工作台存储目录内的文件夹');
      }
      const failure = await shell.openPath(absolute);
      return failure ? { opened: false, message: failure } : { opened: true };
    },
    revealItem: async (relativePath) => {
      // 与 openFolder 同款守卫：只接受工作台存储目录内的相对路径；文件定位还
      // 必须指向真实存在的文件，避免把资源管理器落到任意路径。
      if (
        typeof relativePath !== 'string'
        || relativePath.length === 0
        || isAbsolute(relativePath)
        || relativePath.split(/[\\/]+/).includes('..')
        || !(relativePath === 'storage' || relativePath.startsWith('storage/') || relativePath.startsWith('storage\\'))
      ) {
        throw new Error('只允许定位工作台存储目录内的文件');
      }
      const absolute = resolve(host.dataRoot, relativePath);
      const contained = relative(host.dataRoot, absolute);
      if (contained === '' || contained.startsWith('..') || isAbsolute(contained)) {
        throw new Error('只允许定位工作台存储目录内的文件');
      }
      if (!existsSync(absolute)) throw new Error('文件不存在或已被移动');
      shell.showItemInFolder(absolute);
      return { revealed: true };
    },
    setThemePreference: (preference) => {
      applyThemePreference(preference);
    },
  };
}

function installIpcHandlers(window: BrowserWindow, host: DesktopWindowHost): void {
  const removeHandlers = registerIpcHandlers({
    window,
    origin: host.origin,
    handlers: createDesktopIpcHandlers(window, host),
  });
  host.setIpcHandlerRemover(removeHandlers);
}

export function createWindow(host: DesktopWindowHost): BrowserWindow {
  const origin = host.origin;
  const window = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 1024,
    minHeight: 720,
    show: false,
    webPreferences: {
      preload: host.preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
    },
  });

  // Electron's programmatic loadURL() does not emit will-navigate. Therefore
  // the initial load needs no exception here; same-origin renderer navigation
  // is allowed while cross-origin navigation remains blocked.
  window.webContents.on('will-navigate', (event, url) => {
    if (!sameOrigin(url, origin)) {
      event.preventDefault();
    }
  });
  window.webContents.setWindowOpenHandler((details) => {
    if (sameOrigin(details.url, origin)) {
      window.webContents.downloadURL(details.url);
    }
    return { action: 'deny' };
  });
  window.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });

  window.on('close', (event) => {
    // Keep the window alive until the shared quit flow has finished (or the
    // user cancels). Repeated close clicks must not bypass confirmation.
    event.preventDefault();
    if (!host.isQuitRequested()) app.quit();
  });

  installIpcHandlers(window, host);

  window.once('ready-to-show', () => window.show());
  window.on('closed', () => {
    host.onWindowClosed();
    host.clearIpcHandlers();
  });
  void window.loadURL(host.origin);
  return window;
}
