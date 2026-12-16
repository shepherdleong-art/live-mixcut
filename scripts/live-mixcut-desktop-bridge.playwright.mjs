// Test-side bridge for production UI suites. The browser page receives only the
// same DesktopBridge methods Electron exposes; path selection, per-item HTTP,
// progress events and cancellation stay here in Node. Files and the desktop
// import route remain real.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const PLAYWRIGHT_DESKTOP_SECRET = 'playwright-desktop-bridge-secret-01';

export function desktopImportEnv() {
  return {
    CREATIVE_STUDIO_DESKTOP: '1',
    CREATIVE_STUDIO_DESKTOP_SECRET: PLAYWRIGHT_DESKTOP_SECRET,
  };
}

function isPreviewProxyFile(name) {
  const lower = name.toLowerCase();
  if (lower.endsWith('.part.mp4')) return true;
  const parsed = path.parse(lower);
  return parsed.ext === '.mp4' && /^.*_proxy(-[0-9a-f]{8})?$/.test(parsed.name);
}

async function collectFolderMediaFiles(directory) {
  const files = [];
  const walk = async current => {
    const entries = await fs.promises.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === '.' || entry.name === '..' || entry.isSymbolicLink()) continue;
      const absolute = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.toLowerCase() === 'proxy') continue;
        await walk(absolute);
      } else if (entry.isFile() && ['.mp4', '.mov', '.avi', '.webm'].includes(path.extname(entry.name).toLowerCase())) {
        if (isPreviewProxyFile(entry.name)) continue;
        files.push(absolute);
      }
    }
  };
  await walk(path.resolve(directory));
  return files.sort((left, right) => left.localeCompare(right));
}

function projectIdFromPageUrl(url) {
  const segments = new URL(url).pathname.split('/').filter(Boolean);
  assert.equal(segments[0], 'live-mixcut', `页面不是实拍任务：${url}`);
  assert.equal(segments.length, 2, `页面缺少任务上下文：${url}`);
  return decodeURIComponent(segments[1]);
}

export async function installDesktopImportBridge(page, origin) {
  const pendingSelections = [];
  const issuedRequests = [];
  const controllers = new Map();
  const syntheticRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'live-mixcut-pw-pick-'));
  let syntheticIndex = 0;
  let importDelayMs = 0;

  const materializeFiles = files => files.map(file => {
    if (typeof file === 'string') return path.resolve(file);
    syntheticIndex += 1;
    const directory = path.join(syntheticRoot, String(syntheticIndex));
    fs.mkdirSync(directory, { recursive: true });
    const target = path.join(directory, path.basename(file.name || 'fixture.mp4'));
    fs.writeFileSync(target, file.buffer ?? Buffer.alloc(0));
    return target;
  });

  const emitProgress = async detail => {
    await page.evaluate(value => {
      window.dispatchEvent(new CustomEvent('creative-studio:linked-import-progress', { detail: value }));
    }, detail).catch(() => {});
  };

  await page.exposeFunction('__desktopBridgeChoose', async (kind, context) => {
    const requestId = crypto.randomUUID();
    const next = pendingSelections.shift();
    if (!next) throw new Error(`桌面选择器没有待选文件（${kind}）`);
    assert.equal(next.kind, kind, '桌面选择器类型不匹配');
    const notify = next.notify;
    const release = () => notify?.resolve?.();
    if (next.cancelled) {
      release();
      return kind === 'folder' ? null : { requestId, total: 0, imported: 0, skipped: 0, failed: [], assetIds: [] };
    }
    const files = next.kind === 'folder' ? await collectFolderMediaFiles(next.path) : materializeFiles(next.files);
    const total = files.length;
    if (!total) {
      release();
      return { requestId, total: 0, imported: 0, skipped: 0, failed: [], assetIds: [] };
    }
    const controller = new AbortController();
    controllers.set(requestId, controller);
    issuedRequests.push({ requestId, kind, names: files.map(file => path.basename(file)) });
    if (notify) notify.requestId = requestId;
    const projectId = projectIdFromPageUrl(page.url());
    const importedFailures = [];
    const assetIds = new Set();
    let imported = 0;
    let skipped = 0;
    const shouldAbort = () => controller.signal.aborted;
    const cancelled = () => {
      const error = new Error('已停止');
      error.name = 'AbortError';
      return error;
    };
    const wait = ms => new Promise((resolve, reject) => {
      if (!ms) return resolve();
      const timer = setTimeout(resolve, ms);
      controller.signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(cancelled());
      }, { once: true });
    });
    try {
      for (let index = 0; index < total; index += 1) {
        const filePath = files[index];
        const name = path.basename(filePath);
        if (shouldAbort()) {
          importedFailures.push({ index, name, message: '已停止' });
          await emitProgress({ requestId, completed: index + 1, total, name, status: 'failed' });
          continue;
        }
        if (notify) notify.started?.(requestId, index);
        await emitProgress({ requestId, completed: index, total, name, status: 'processing' });
        try {
          await wait(importDelayMs);
          const response = await fetch(`${origin}/api/desktop/import-linked`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-creative-studio-desktop-secret': PLAYWRIGHT_DESKTOP_SECRET,
            },
            body: JSON.stringify({ projectId, batchId: context?.batchId, filePaths: [filePath] }),
            signal: controller.signal,
          });
          const payload = await response.json().catch(() => null);
          if (shouldAbort()) throw cancelled();
          if (!response.ok) {
            const message = payload && typeof payload.message === 'string' ? payload.message : `原片登记失败（HTTP ${response.status}）`;
            importedFailures.push({ index, name, message });
            await emitProgress({ requestId, completed: index + 1, total, name, status: 'failed' });
            continue;
          }
          const receipt = Array.isArray(payload?.receipts) ? payload.receipts[0] : null;
          if (receipt?.assetId) assetIds.add(receipt.assetId);
          if (receipt?.status === 'imported') {
            imported += 1;
            await emitProgress({ requestId, completed: index + 1, total, name, status: 'imported' });
          } else if (receipt?.status === 'skipped') {
            skipped += 1;
            await emitProgress({ requestId, completed: index + 1, total, name, status: 'skipped' });
          } else {
            importedFailures.push({ index, name, message: receipt?.message || '原片登记失败' });
            await emitProgress({ requestId, completed: index + 1, total, name, status: 'failed' });
          }
        } catch (error) {
          if (shouldAbort() || error?.name === 'AbortError') {
            importedFailures.push({ index, name, message: '已停止' });
            await emitProgress({ requestId, completed: index + 1, total, name, status: 'failed' });
          } else {
            importedFailures.push({ index, name, message: error instanceof Error ? error.message.slice(0, 300) : '原片登记失败' });
            await emitProgress({ requestId, completed: index + 1, total, name, status: 'failed' });
          }
        }
      }
      const result = { requestId, total, imported, skipped, failed: importedFailures, assetIds: [...assetIds] };
      release();
      return result;
    } catch (error) {
      release();
      throw error;
    } finally {
      controllers.delete(requestId);
    }
  });
  await page.exposeFunction('__desktopBridgeCancel', requestId => {
    const controller = controllers.get(requestId);
    if (!controller) return false;
    controller.abort();
    return true;
  });

  await page.addInitScript(() => {
    window.desktopBridge = Object.freeze({
      platform: async () => 'windows',
      chooseMediaFiles: context => window.__desktopBridgeChoose('files', context),
      chooseFolder: context => window.__desktopBridgeChoose('folder', context),
      cancelLinkedImport: requestId => window.__desktopBridgeCancel(requestId),
      chooseBgmFolder: async () => null,
      getAppVersion: async () => 'playwright',
      relocateLinkedSource: async () => ({ relocated: false }),
      openFolder: async () => ({ opened: false }),
      revealItem: async () => ({ revealed: false }),
      setThemePreference: async () => {},
      onQuitRequested: () => () => {},
    });
  });
  return {
    get issuedRequests() { return [...issuedRequests]; },
    setImportDelay(ms) { importDelayMs = ms; },
    async expectNativePicker(kind = 'files') {
      await page.getByRole('button', { name: kind === 'folder' ? '选择文件夹' : '选择视频', exact: true }).waitFor({ state: 'visible' });
    },
    async pickFiles(filesOrFolder, { notify } = {}) {
      if (Array.isArray(filesOrFolder)) return this.chooseFiles(filesOrFolder, { notify });
      return this.pickFolder(filesOrFolder, { notify });
    },
    async pickFolder(folder, { notify } = {}) {
      pendingSelections.push({ kind: 'folder', path: folder, notify });
      await page.getByRole('button', { name: '选择文件夹', exact: true }).click();
    },
    async chooseFiles(files, options) {
      pendingSelections.push({ kind: 'files', files, notify: options?.notify });
      await page.getByRole('button', { name: '选择视频', exact: true }).click();
    },
    async cancelFiles({ notify } = {}) {
      pendingSelections.push({ kind: 'files', cancelled: true, files: [], notify });
      await page.getByRole('button', { name: '选择视频', exact: true }).click();
    },
    async cancelFolder({ notify } = {}) {
      pendingSelections.push({ kind: 'folder', cancelled: true, path: '', notify });
      await page.getByRole('button', { name: '选择文件夹', exact: true }).click();
    },
    cleanup() {
      fs.rmSync(syntheticRoot, { recursive: true, force: true });
    },
  };
}
