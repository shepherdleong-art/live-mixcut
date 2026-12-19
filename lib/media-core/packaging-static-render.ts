import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { dataRoot } from '../data-root.ts';
import { processLifecycle } from '../process-lifecycle.ts';
import {
  buildTimelineVars, packagingBrowserExecutable, resolvePackagingDir, resolvePackagingTemplateDir,
} from './packaging-runtime.ts';
import {
  buildPackagingVars, type FinalEditPackagingConfig,
} from './packaging-vars.ts';
import { buildConfigFontFacesCss, safeFontFilename, userFontDir } from './packaging-font.ts';
import { extractPackagingPalette, resolveTemplateHueMode } from './packaging-palette.ts';
import type { PackagingOverlayCueAsset } from './packaging-overlay-filter.ts';

const STATIC_RENDERER_VERSION = 'packaging-static-assets/5';
const CUE_FADE_SEC = 0.3;

interface StaticPage {
  setViewport(input: { width: number; height: number; deviceScaleFactor: number }): Promise<void>;
  setDefaultTimeout(ms: number): void;
  goto(url: string, options: { waitUntil: string; timeout: number }): Promise<unknown>;
  evaluate<T = unknown>(expression: string): Promise<T>;
  waitForFunction(expression: string, options: { timeout: number }): Promise<unknown>;
  screenshot(options: {
    type?: 'png'; omitBackground?: boolean; path?: string;
    clip?: { x: number; y: number; width: number; height: number };
  }): Promise<Uint8Array>;
  close(): Promise<void>;
  on(event: string, listener: (value: unknown) => void): void;
}

interface StaticBrowser {
  newPage(): Promise<StaticPage>;
  close(): Promise<void>;
  connected?: boolean;
  process?(): { ref?(): void; unref?(): void; kill?(): boolean } | null;
  on(event: 'disconnected', listener: () => void): void;
}

interface PuppeteerModule {
  launch(options: Record<string, unknown>): Promise<StaticBrowser>;
}

export interface PackagingStaticAssets {
  key: string;
  coverPngPath: string;
  cues: PackagingOverlayCueAsset[];
  cacheHit: boolean;
  captureMs: number;
}

interface CachedManifest {
  version: string;
  coverPng: string;
  cues: Array<{
    id: string; png: string; x: number; y: number; width: number; height: number;
    startSec: number; fadeStartSec: number; fadeEndSec: number;
  }>;
}

let browser: StaticBrowser | null = null;
let browserLaunch: Promise<StaticBrowser> | null = null;
let page: StaticPage | null = null;
let pageQueue: Promise<void> = Promise.resolve();
const jobs = new Map<string, Promise<PackagingStaticAssets>>();
let exitHookInstalled = false;
const isTestProcess = /\.test\.(?:ts|mjs|js)$/i.test(process.argv[1] ?? '');
const debug = process.env.PACKAGING_STATIC_DEBUG === '1'
  ? (message: string, detail?: unknown) => console.info('[packaging-static]', message, detail ?? '')
  : () => {};

async function within<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`包装静态渲染${label}超时（${timeoutMs}ms）`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).filter(key => record[key] !== undefined).sort()
    .map(key => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`;
}

function hashFile(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function chromeExecutable(): string {
  return packagingBrowserExecutable(resolvePackagingDir());
}

async function launchBrowser(): Promise<StaticBrowser> {
  if (browser && browser.connected !== false) return browser;
  if (browserLaunch) return browserLaunch;
  if (processLifecycle.shuttingDown) throw new Error('实拍服务正在退出，不能启动包装渲染');
  browserLaunch = (async () => {
    const require = createRequire(path.join(resolvePackagingDir(), 'package.json'));
    const puppeteer = require('puppeteer-core') as PuppeteerModule;
    const executablePath = chromeExecutable();
    if (!fs.existsSync(executablePath)) throw new Error(`包装浏览器不存在：${executablePath}`);
    const launched = await puppeteer.launch({
      executablePath,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--allow-file-access-from-files',
        '--hide-scrollbars', '--mute-audio'],
    });
    launched.on('disconnected', () => {
      if (browser === launched) browser = null;
      page = null;
    });
    browser = launched;
    if (!exitHookInstalled) {
      exitHookInstalled = true;
      process.once('exit', () => { browser?.process?.()?.kill?.(); });
    }
    return launched;
  })().finally(() => { browserLaunch = null; });
  return browserLaunch;
}

async function withPage<T>(signal: AbortSignal, task: (target: StaticPage) => Promise<T>): Promise<T> {
  let release!: () => void;
  const previous = pageQueue;
  pageQueue = new Promise<void>(resolve => { release = resolve; });
  let abort: (() => void) | null = null;
  try {
    await previous;
    signal.throwIfAborted();
    const activeBrowser = await launchBrowser();
    activeBrowser.process?.()?.ref?.();
    if (!page) {
      page = await activeBrowser.newPage();
      page.setDefaultTimeout(30_000);
      page.on('pageerror', error => debug('pageerror', error));
      page.on('console', message => debug('console', message));
    }
    const target = page;
    abort = () => {
      void target.close().catch(() => undefined);
      if (page === target) page = null;
    };
    signal.addEventListener('abort', abort, { once: true });
    try {
      const result = await task(target);
      signal.throwIfAborted();
      return result;
    } catch (error) {
      await target.close().catch(() => undefined);
      if (page === target) page = null;
      throw error;
    }
  } finally {
    if (abort) signal.removeEventListener('abort', abort);
    release();
    if (jobs.size === 0) browser?.process?.()?.unref?.();
  }
}

export async function disposePackagingStaticRenderer(): Promise<void> {
  const activeBrowser = browser;
  browser = null;
  page = null;
  browserLaunch = null;
  if (activeBrowser) await activeBrowser.close().catch(() => undefined);
}

function scheduleTestProcessDispose(): void {
  if (!isTestProcess) return;
  const timer = setTimeout(() => {
    if (jobs.size === 0) void disposePackagingStaticRenderer();
  }, 50);
  timer.unref();
}

function copyDir(source: string, target: string): void {
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else fs.copyFileSync(from, to);
  }
}

function linkOrCopyDir(source: string, target: string): void {
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) {
      linkOrCopyDir(from, to);
      continue;
    }
    try {
      fs.linkSync(from, to);
    } catch {
      fs.copyFileSync(from, to);
    }
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function cueTiming(cue: { startSec: number; endSec: number }, coverSec: number, totalSec: number) {
  const startSec = clamp(cue.startSec, coverSec + 0.15, Math.max(coverSec + 0.2, totalSec - 0.1));
  const fadeEndSec = clamp(cue.endSec + CUE_FADE_SEC, startSec + 1.2, totalSec);
  return { startSec, fadeStartSec: fadeEndSec - CUE_FADE_SEC, fadeEndSec };
}

function evenCues<T extends { id: string; text: string; startSec: number; endSec: number }>(
  cues: readonly T[], coverSec: number, totalSec: number,
): Array<T & { startSec: number; endSec: number }> {
  const span = Math.max(1, totalSec - coverSec - 0.4);
  return cues.map((cue, index) => {
    const slot = span / cues.length;
    const startSec = coverSec + index * slot + slot * 0.05;
    return { ...cue, startSec, endSec: Math.min(startSec + Math.max(1.2, slot * 0.85), totalSec) };
  });
}

function fontIdentity(config: FinalEditPackagingConfig): Record<string, { file: string; sha256: string } | null> {
  const result: Record<string, { file: string; sha256: string } | null> = {};
  for (const [slot, font] of [['title', config.titleFont], ['subtitle', config.subtitleFont],
    ['point', config.pointFont]] as const) {
    const file = safeFontFilename(font?.file);
    if (!file) { result[slot] = null; continue; }
    const absolute = path.join(userFontDir(), file);
    result[slot] = fs.existsSync(absolute) ? { file, sha256: hashFile(absolute) } : null;
  }
  return result;
}

function coverCachePath(key: string): string {
  return path.join(dataRoot(), 'storage', 'live-mixcut', 'cache', 'packaging-cover-v1', key, 'cover.png');
}

function prepareWorkDir(input: {
  templateDir: string;
  html: string;
  vars: Record<string, unknown>;
  palette: { d: string; l: string };
  config: FinalEditPackagingConfig;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  target: string;
}): void {
  copyDir(input.templateDir, input.target);
  const sharedFonts = path.join(resolvePackagingDir(), 'fonts');
  if (fs.existsSync(sharedFonts)) linkOrCopyDir(sharedFonts, path.join(input.target, 'fonts'));
  const userFonts = userFontDir();
  for (const font of [input.config.titleFont, input.config.subtitleFont, input.config.pointFont]) {
    const file = safeFontFilename(font?.file);
    const source = file ? path.join(userFonts, file) : '';
    if (!file || !fs.existsSync(source)) continue;
    const target = path.join(input.target, 'fonts', 'user', file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
  }
  let html = input.html
    .replace(/data-duration="[^"]*"/, `data-duration="${input.durationSec.toFixed(6)}"`)
    .replace(/data-fps="[^"]*"/, `data-fps="${input.fps}"`)
    .replace(/data-width="[^"]*"/, `data-width="${input.width}"`)
    .replace(/data-height="[^"]*"/, `data-height="${input.height}"`);
  const scriptJson = (value: unknown) => stableJson(value).replaceAll('<', '\\u003c');
  const injected = `<style>html,body{background:transparent!important;background-image:none!important}</style>`
    + buildConfigFontFacesCss(input.config)
    + `<script>window.__hyperframes={getVariables:()=>(${scriptJson(input.vars)})};`
    + `window.__palette=${scriptJson(input.palette)};</script>`;
  html = html.replace('<head>', `<head>${injected}`);
  fs.writeFileSync(path.join(input.target, 'index.html'), html);
}

async function settle(pageTarget: StaticPage, seek: number): Promise<void> {
  await pageTarget.evaluate(`
    (() => {
      const timeline = window.__timelines && window.__timelines.overlay;
      if (!timeline) throw new Error('包装时间线未就绪');
      timeline.pause();
      timeline.seek(${seek.toFixed(6)});
    })()
  `);
  await pageTarget.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
}

async function captureAssets(input: {
  config: FinalEditPackagingConfig;
  coverPath: string;
  totalSec: number;
  coverSec: number;
  width: number;
  height: number;
  fps: number;
  signal: AbortSignal;
  coverOnly?: boolean;
  coverCachePath: string;
  targetDir: string;
}): Promise<CachedManifest> {
  const packagingDir = resolvePackagingDir();
  const templateDir = resolvePackagingTemplateDir(packagingDir, input.config.template);
  const palette = await extractPackagingPalette(input.coverPath, resolveTemplateHueMode(templateDir));
  const vars = buildTimelineVars({
    vars: buildPackagingVars({ subtitleCues: [], overrides: input.config.varsOverrides }),
    totalSec: input.totalSec, coverSec: input.coverSec,
    pointCues: input.config.pointCues ?? [], pointCuesMode: input.config.pointCuesMode ?? 'none',
    layouts: input.config.layouts,
    fonts: Object.fromEntries(([['title', input.config.titleFont], ['subtitle', input.config.subtitleFont],
      ['point', input.config.pointFont]] as const).flatMap(([slot, font]) => {
      const file = safeFontFilename(font?.file);
      return file && fs.existsSync(path.join(userFontDir(), file)) ? [[`${slot}File`, file]] : [];
    })),
  });
  const workDir = path.join(dataRoot(), 'storage', 'packaging', 'static-render',
    `${process.pid}-${randomUUID()}`);
  const assetsDir = path.join(input.targetDir, STABLE_ASSETS_DIR);
  fs.mkdirSync(assetsDir, { recursive: true });
  prepareWorkDir({
    templateDir, html: fs.readFileSync(path.join(templateDir, 'index.html'), 'utf8'), vars, palette,
    config: input.config, width: input.width, height: input.height, fps: input.fps,
    durationSec: input.totalSec, target: workDir,
  });
  try {
    return await withPage(input.signal, async target => {
      await target.setViewport({ width: input.width, height: input.height, deviceScaleFactor: 1 });
      debug('goto', { template: input.config.template, width: input.width, height: input.height });
      await within(target.goto(pathToFileURL(path.join(workDir, 'index.html')).href,
        { waitUntil: 'networkidle0', timeout: 30_000 }), 35_000, '页面加载');
      await within(target.waitForFunction('Boolean(window.__timelines && window.__timelines.overlay)', { timeout: 15_000 }),
        20_000, '时间线就绪');
      await within(target.evaluate('document.fonts.ready.then(() => true)'), 20_000, '字体加载');
      debug('ready');
      input.signal.throwIfAborted();

      const coverPng = path.join(assetsDir, 'cover.png');
      if (fs.existsSync(input.coverCachePath)) {
        fs.copyFileSync(input.coverCachePath, coverPng);
      } else {
        await settle(target, Math.max(0.04, input.coverSec / 2));
        await target.evaluate("document.querySelectorAll('[data-point-id^=\"cue:\"]').forEach(el => el.style.visibility='hidden')");
        await within(target.screenshot({ type: 'png', omitBackground: true, path: coverPng }), 30_000, '封面截图');
        fs.mkdirSync(path.dirname(input.coverCachePath), { recursive: true });
        fs.copyFileSync(coverPng, input.coverCachePath);
      }

      const configured = input.coverOnly ? [] : (input.config.pointCues ?? []).filter(cue => cue.text.trim());
      const timed = input.config.pointCuesMode === 'even'
        ? evenCues(configured, input.coverSec, input.totalSec) : configured;
      const cues: CachedManifest['cues'] = [];
      for (const cue of timed) {
        const timing = cueTiming(cue, input.coverSec, input.totalSec);
        const captureAt = timing.fadeStartSec > timing.startSec + CUE_FADE_SEC + 0.02
          ? timing.startSec + CUE_FADE_SEC + 0.02
          : (timing.startSec + timing.fadeStartSec) / 2;
        await settle(target, captureAt);
        const idJson = JSON.stringify(`cue:${cue.id}`);
        const rect = await target.evaluate<{ x: number; y: number; width: number; height: number } | null>(`
          (() => {
            const wanted = ${idJson};
            const target = [...document.querySelectorAll('[data-point-id]')]
              .find(el => el.dataset.pointId === wanted);
            if (!target) return null;
            for (const child of document.body.children) child.style.visibility = 'hidden';
            let node = target;
            while (node && node !== document.body) {
              node.style.visibility = 'visible';
              node = node.parentElement;
            }
            for (const el of document.querySelectorAll('[data-point-id]')) {
              if (el !== target) el.style.visibility = 'hidden';
            }
            const box = target.getBoundingClientRect();
            return { x: box.x, y: box.y, width: box.width, height: box.height };
          })()
        `);
        if (!rect) continue;
        const padding = 28;
        const clipX = Math.max(0, rect.x - padding);
        const clipY = Math.max(0, rect.y - padding);
        const clipWidth = Math.min(input.width - clipX, rect.width + padding * 2);
        const clipHeight = Math.min(input.height - clipY, rect.height + padding * 2);
        if (clipWidth <= 0 || clipHeight <= 0) continue;
        const shot = await within(target.screenshot({ type: 'png', omitBackground: true,
          clip: { x: clipX, y: clipY, width: clipWidth, height: clipHeight } }), 30_000, '便签截图');
        const trimmed = await sharp(shot).trim({ threshold: 1 }).toBuffer({ resolveWithObject: true });
        if (!trimmed.info.width || !trimmed.info.height) continue;
        const x = clipX - Number((trimmed.info as { trimOffsetLeft?: number }).trimOffsetLeft ?? 0);
        const y = clipY - Number((trimmed.info as { trimOffsetTop?: number }).trimOffsetTop ?? 0);
        const png = `cue-${cues.length + 1}.png`;
        await fsp.writeFile(path.join(assetsDir, png), trimmed.data);
        cues.push({ id: cue.id, png, x, y, width: trimmed.info.width, height: trimmed.info.height, ...timing });
      }
      return { version: STATIC_RENDERER_VERSION, coverPng: 'cover.png', cues };
    });
  } finally {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

const STABLE_ASSETS_DIR = 'assets';

function manifestPath(targetDir: string): string {
  return path.join(targetDir, STABLE_ASSETS_DIR, 'manifest.json');
}

function readCached(targetDir: string): CachedManifest | null {
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath(targetDir), 'utf8')) as CachedManifest;
    if (manifest.version !== STATIC_RENDERER_VERSION) return null;
    if (!fs.existsSync(path.join(targetDir, STABLE_ASSETS_DIR, manifest.coverPng))) return null;
    for (const cue of manifest.cues) {
      if (!fs.existsSync(path.join(targetDir, STABLE_ASSETS_DIR, cue.png))) return null;
    }
    return manifest;
  } catch {
    return null;
  }
}

export async function materializePackagingStaticAssets(input: {
  config: FinalEditPackagingConfig;
  coverPath: string;
  totalSec: number;
  coverSec: number;
  width: number;
  height: number;
  fps: number;
  signal: AbortSignal;
  coverOnly?: boolean;
}): Promise<PackagingStaticAssets> {
  input.signal.throwIfAborted();
  const templateDir = resolvePackagingTemplateDir(resolvePackagingDir(), input.config.template);
  const palette = await extractPackagingPalette(input.coverPath, resolveTemplateHueMode(templateDir));
  const mode = input.config.pointCuesMode ?? 'none';
  const cuesForKey = input.coverOnly ? [] : (input.config.pointCues ?? []).filter(cue => cue.text.trim());
  const coverKey = createHash('sha256').update(stableJson({
    version: STATIC_RENDERER_VERSION,
    template: input.config.template,
    templateHash: hashFile(path.join(templateDir, 'index.html')),
    varsOverrides: input.config.varsOverrides,
    layouts: input.config.layouts,
    fonts: fontIdentity(input.config),
    coverSec: input.coverSec,
    width: input.width,
    height: input.height,
    palette,
  })).digest('hex');
  const sharedCoverPath = coverCachePath(coverKey);
  if (input.coverOnly && fs.existsSync(sharedCoverPath)) {
    return { key: coverKey, coverPngPath: sharedCoverPath, cues: [], cacheHit: true, captureMs: 0 };
  }
  const key = createHash('sha256').update(stableJson({
    version: STATIC_RENDERER_VERSION,
    coverOnly: input.coverOnly === true,
    template: input.config.template,
    templateHash: hashFile(path.join(templateDir, 'index.html')),
    varsOverrides: input.config.varsOverrides,
    layouts: input.config.layouts,
    pointCues: mode === 'even' ? evenCues(cuesForKey, input.coverSec, input.totalSec) : cuesForKey,
    pointCuesMode: mode,
    fonts: fontIdentity(input.config),
    totalSec: input.totalSec,
    coverSec: input.coverSec,
    width: input.width,
    height: input.height,
    fps: input.fps,
    palette,
  })).digest('hex');
  const cacheRoot = path.join(dataRoot(), 'storage', 'live-mixcut', 'cache', 'packaging-static-v1', key);
  const cached = readCached(cacheRoot);
  if (cached) {
    return {
      key, coverPngPath: path.join(cacheRoot, STABLE_ASSETS_DIR, cached.coverPng),
      cues: cached.cues.map(cue => ({ ...cue, pngPath: path.join(cacheRoot, STABLE_ASSETS_DIR, cue.png) })),
      cacheHit: true, captureMs: 0,
    };
  }
  let job = jobs.get(key);
  if (!job) {
    const started = performance.now();
    job = (async () => {
      const temp = `${cacheRoot}.${randomUUID()}.tmp`;
      await fsp.mkdir(path.dirname(cacheRoot), { recursive: true });
      try {
        const manifest = await captureAssets({ ...input, coverCachePath: sharedCoverPath, targetDir: temp });
        await fsp.writeFile(manifestPath(temp), JSON.stringify(manifest, null, 2));
        // 同一内容可能由两个制作进程同时发布。复用先落盘的完整缓存，避免删除正在使用的封面。
        for (let attempt = 0; ; attempt++) {
          const published = readCached(cacheRoot);
          if (published) {
            await fsp.rm(temp, { recursive: true, force: true, maxRetries: 3 });
            return {
              key, coverPngPath: path.join(cacheRoot, STABLE_ASSETS_DIR, published.coverPng),
              cues: published.cues.map(cue => ({ ...cue, pngPath: path.join(cacheRoot, STABLE_ASSETS_DIR, cue.png) })),
              cacheHit: true, captureMs: performance.now() - started,
            };
          }
          try {
            if (fs.existsSync(cacheRoot) && !readCached(cacheRoot)) {
              await fsp.rm(cacheRoot, { recursive: true, force: true, maxRetries: 3 });
            }
            await fsp.rename(temp, cacheRoot);
            break;
          } catch (error) {
            if (attempt >= 6 || !['EPERM', 'EACCES', 'EBUSY', 'EEXIST', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
            await new Promise(resolve => setTimeout(resolve, 80 * (attempt + 1)));
          }
        }
        return {
          key, coverPngPath: path.join(cacheRoot, STABLE_ASSETS_DIR, manifest.coverPng),
          cues: manifest.cues.map(cue => ({ ...cue, pngPath: path.join(cacheRoot, STABLE_ASSETS_DIR, cue.png) })),
          cacheHit: false, captureMs: performance.now() - started,
        } satisfies PackagingStaticAssets;
      } catch (error) {
        await fsp.rm(temp, { recursive: true, force: true }).catch(() => undefined);
        throw error;
      }
    })().finally(() => {
      jobs.delete(key);
      scheduleTestProcessDispose();
    });
    jobs.set(key, job);
  }
  return job;
}

export const PACKAGING_STATIC_RENDERER_VERSION = STATIC_RENDERER_VERSION;
