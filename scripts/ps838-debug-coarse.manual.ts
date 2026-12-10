/**
 * 调试：直接跑 Luna 粗定位阶段，把模型原始输出打出来。
 *
 * `cameraSegments 非法` 说明解析器拒绝了模型返回的结构；这里不猜字段，
 * 直接把 DeepSeek 的真实响应对齐到解析器的检查点上看是哪一项不合规。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';

register('./typescript-extension-loader.mjs', import.meta.url);

const args = process.argv.slice(2);
const argOf = (name: string): string | null => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] ?? null : null;
};

const root = path.resolve(argOf('--root') ?? path.join('.cache', 'ps838-live'));
const file = argOf('--file') ?? 'IMG_1041.MP4';
const sourceDir = process.env.PS838_DIR ?? 'H:\\2026\\十二月AI\\20261204-PS838';
const appDataRoot = path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), 'LiveMixcut');

fs.mkdirSync(path.join(root, 'data'), { recursive: true });
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
const envFile = path.join(appDataRoot, '.env.local');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2];
  }
}

const { getDb } = await import('../lib/db.ts');
const db = getDb();
const { resolveLunaBoundaryStages } = await import('../lib/media-core/luna-boundary/service.ts');
const { loadFormulaLunaStageCache } = await import('../lib/live-mixcut/formula/material-luna-boundary-store.ts');
const { parseLunaCoarseResponse } = await import('../lib/media-core/luna-boundary/parsing.ts');

const stages = await resolveLunaBoundaryStages('deepseek', {
  loadStage: async identity => loadFormulaLunaStageCache(db, 'ps838-live', identity),
});

const cacheDir = path.join(root, 'storage', 'luna-debug');
fs.mkdirSync(cacheDir, { recursive: true });
const controller = new AbortController();
const prepared = await stages.prepareVideo({ filePath: path.join(sourceDir, file), signal: controller.signal });
console.log('prepared', JSON.stringify({ durationUs: prepared.timing.durationUs, frames: prepared.frames?.length ?? 0 }));

const fact = await stages.locateCoarse({
  prepared, cacheDir, projectTaskScope: 'ps838-live', contentFingerprint: 'debug', signal: controller.signal,
});
console.log('status', fact.status);
console.log('failure', JSON.stringify(fact.failure));
const raw = fact.response?.raw;
console.log('\n--- raw response ---');
console.log(typeof raw === 'string' ? raw.slice(0, 4000) : JSON.stringify(raw, null, 2)?.slice(0, 4000));

fs.writeFileSync(path.join('.cache', 'ps838-live-evidence', `coarse-raw-${file.replace(/\W/g, '_')}.json`),
  JSON.stringify({ fact, raw }, null, 2));
process.exit(0);
