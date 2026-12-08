/**
 * S0 冻结：把工单 03 需要「跑模型前就固定」的东西落盘并算 SHA-256。
 *
 * 全部为**本机只读**动作（读原片算全文件 SHA-256、读生产库快照、读第一阶段已落盘证据），
 * 不发任何模型请求。产物：
 *   frozen/samples.frozen.json        24 条原片全文件指纹（与工作台内容指纹同口径）
 *   frozen/human-annotations.json     23 条人工有效片段 + G10「废片」（来源 hash 记录在案）
 *   frozen/references.frozen.json     口播/用途参考（第一阶段冻结 + 本次恢复）
 *   frozen/asr-cache.json             24 条原声识别缓存（含 serviceIdentityJson）
 *   frozen/detail-pages.json          冻结详情页（2 张 XM1A 长图）
 *   frozen/selling-points.json        冻结卖点清单（21 条，源于同一组详情页的真实提取）
 *   frozen/method-versions.json       组内方法版本与调度配置
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import { DATA_ROOT, DETAIL_SOURCE, DOCS_FROZEN_DIR, FROZEN_DIR, LIVE_DB, PHASE1, PROVIDER_MODELS, REPO_ROOT } from './paths.mjs';
import { SAMPLES, samplePath } from '../../../experiments/offline-benchmark/lib/samples.mjs';

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buffer = Buffer.allocUnsafe(8 * 1024 * 1024);
  try {
    for (;;) {
      const read = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (!read) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

export function sha256Json(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function writeJson(target, value) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  return { path: target, sha256: crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex') };
}

/** 24 条原片全文件 SHA-256，并与第一阶段三种指纹交叉核对。 */
export function freezeSamples(log = () => {}) {
  const manifest = fs.existsSync(PHASE1.manifest) ? readJson(PHASE1.manifest) : { samples: [] };
  const head8 = new Map((manifest.samples ?? []).map(sample => [sample.id, sample]));
  const historical = readJson(PHASE1.historicalCache);
  const historicalByFp = new Map();
  for (const result of historical.results ?? []) {
    const fp = result.contentFingerprint ?? result.fingerprint;
    if (fp) historicalByFp.set(String(fp).replace(/^sha256:/u, ''), result.sampleId ?? result.id);
  }
  const items = [];
  for (const sample of SAMPLES) {
    const file = samplePath(sample);
    if (!fs.existsSync(file)) throw new Error(`样本原片缺失：${sample.id} → ${file}`);
    const started = Date.now();
    const digest = sha256File(file);
    const stat = fs.statSync(file);
    const phase1 = head8.get(sample.id);
    items.push({
      id: sample.id,
      group: sample.group,
      product: sample.group === 'A' ? 'UY1X-柜子' : 'XM1A-胡桃楸',
      sourcePath: file,
      sizeBytes: stat.size,
      listedDurationSec: sample.listedDurationSec,
      sha256: `sha256:${digest}`,
      manifestHead8MiB: phase1?.fingerprint?.digest ?? null,
      manifestHead8Matches: phase1?.fingerprint ? phase1.fingerprint.sizeBytes === stat.size : null,
      historicalCacheSample: historicalByFp.get(digest) ?? null,
      hashMs: Date.now() - started,
    });
    log(`${sample.id} ${digest.slice(0, 12)} ${(stat.size / 1048576).toFixed(1)}MiB ${Date.now() - started}ms`);
  }
  const mismatch = items.filter(item => item.manifestHead8Matches === false);
  return {
    schema: 't03-frozen-samples/1',
    fingerprintAlgorithm: 'sha256(full-file) — 与 lib/live-mixcut/fingerprint.ts 的工作台内容指纹同口径',
    provenance: {
      samples: 'experiments/offline-benchmark/lib/samples.mjs:32-188（24 条固定样本）',
      manifest: 'outputs/verification/01-offline-benchmark/manifest.json（head-8MiB 指纹，仅作大小交叉核对）',
      historicalCache: 'outputs/verification/07-vision-grid/workbench-dry-run/historical-cache-candidates.json（18 条全文件指纹）',
    },
    sizeMismatch: mismatch.map(item => item.id),
    items,
  };
}

/** 23 条人工端点 + G10 废片：值从三处派生文件交叉恢复（原始网页导出已丢失）。 */
export function freezeHumanAnnotations() {
  const replay = readJson(PHASE1.boundaryReplay);
  const routing = readJson(PHASE1.routingReplay);
  const routingRows = new Map((routing.rows ?? []).map(row => [row.sampleId ?? row.id, row]));
  const items = [];
  for (const row of replay.rawRows ?? []) {
    const id = row.sampleId ?? row.id;
    const human = row.human ?? {};
    const mirrored = routingRows.get(id)?.human ?? null;
    const same = JSON.stringify(mirrored ?? null) === JSON.stringify(human ?? null);
    items.push({
      id,
      inUs: human.inUs ?? null,
      outUs: human.outUs ?? null,
      undetermined: Boolean(human.undetermined),
      reason: human.reason ?? '',
      crossCheckedInRoutingReplay: same,
    });
  }
  return {
    schema: 't03-frozen-human-annotations/1',
    annotationsSha256: replay.annotationsSha256 ?? routing.annotationsSha256 ?? null,
    annotationBatch: replay.batch ?? routing.batch ?? null,
    provenance: {
      primary: 'outputs/verification/01-offline-benchmark/boundary-replay/results.json → rawRows[].human',
      mirror: 'outputs/verification/07-vision-grid/routing-replay/results.json → rows[].human（逐条相等即交叉验证通过）',
      originalExport: '网页打点导出 JSON 已丢失；annotationsSha256 = 9dd06224… 被三处派生文件一致记录',
      discipline: '不从 annotations/draft.json 或 report.md 的「人工入点」列取数（那里是草案，全为 —）',
    },
    items,
  };
}

/** 口播身份 + 用途参考：第一阶段冻结的 14 条 folder / 24 条 speech，G 组用途另行恢复。 */
export function freezeReferences(recoveredUsage) {
  const refs = readJson(PHASE1.references);
  const items = [];
  for (const sample of SAMPLES) {
    const frozen = (refs.samples ?? {})[sample.id] ?? null;
    const recovered = recoveredUsage[sample.id] ?? null;
    items.push({
      id: sample.id,
      speechExpected: frozen?.speech ?? null,
      visibleExpected: frozen?.visible ?? null,
      folderExpectedFrozen: frozen?.folder ?? null,
      folderExpectedRecovered: recovered ? recovered.folders : null,
      folderRecoveredSource: recovered ? recovered.source : null,
      folderScored: Boolean(frozen?.folder || recovered),
      folderExcludedReason: sample.id === 'P07'
        ? '拍摄意图「痛点开头」与实际画面（木样平稳横移）冲突，用途不计分（工单 03 :14 单列）'
        : sample.id === 'G10' ? '人工标为废片，用途不计分' : null,
    });
  }
  return {
    schema: 't03-frozen-references/1',
    provenance: {
      phase1: 'outputs/verification/07-vision-grid/references.frozen.json（grid-content-reference/1：speech 24/24、folder 14/24）',
      missing: '07 报告引用的 experiments/offline-benchmark/workbench-content-reference.json 在磁盘与 git 历史中都不存在',
      recovery: 'G01–G09 的允许用途由执行者按原片画面证据重标，逐条记录 source',
    },
    items,
  };
}

/** 24 条原声识别缓存：从生产库按内容指纹取（不重跑 ASR）。 */
export function freezeAsrCache(db) {
  const identity = db.prepare('SELECT serviceIdentityJson, count(*) c FROM live_mixcut_formula_source_speech_cache GROUP BY 1').all();
  const identities = identity.map(row => ({ serviceIdentityJson: row.serviceIdentityJson, rows: row.c }));
  const rows = [];
  const missing = [];
  for (const sample of SAMPLES) {
    const fp = `sha256:${sha256FileCached(sample.id)}`;
    const row = db.prepare(`SELECT projectId, contentFingerprint, serviceIdentityJson, mediaDurationUs, status, transcriptJson, createdAt
      FROM live_mixcut_formula_source_speech_cache WHERE contentFingerprint=? ORDER BY createdAt DESC LIMIT 1`).get(fp);
    if (!row) { missing.push(sample.id); continue; }
    rows.push({
      id: sample.id,
      sourceProjectId: row.projectId,
      contentFingerprint: row.contentFingerprint,
      serviceIdentityJson: row.serviceIdentityJson,
      mediaDurationUs: row.mediaDurationUs,
      status: row.status,
      transcriptJson: row.transcriptJson,
      createdAt: row.createdAt,
    });
  }
  return {
    schema: 't03-frozen-asr-cache/1',
    table: 'live_mixcut_formula_source_speech_cache',
    identities,
    missing,
    rows,
  };
}

// 指纹只算一次：freeze-samples 与 asr 缓存都要用，缓存到进程内。
const fingerprintCache = new Map();
function sha256FileCached(sampleId) {
  if (!fingerprintCache.has(sampleId)) {
    const sample = SAMPLES.find(entry => entry.id === sampleId);
    fingerprintCache.set(sampleId, sha256File(samplePath(sample)));
  }
  return fingerprintCache.get(sampleId);
}

/** 冻结详情页：2 张 XM1A 详情长图（同商品、同来源指纹）+ 21 条冻结卖点清单。 */
export function freezeDetailAndPoints(db) {
  const images = db.prepare(`SELECT id, projectId, sourceName, storagePath, contentFingerprint, width, height, sortOrder, createdAt
    FROM live_mixcut_viral_detail_images WHERE projectId=? ORDER BY sortOrder`).all(DETAIL_SOURCE.projectId);
  const library = db.prepare('SELECT * FROM live_mixcut_viral_selling_point_libraries WHERE id=?').get(DETAIL_SOURCE.libraryId);
  const points = db.prepare(`SELECT ordinal, title, factText, detail, evidence, limitsJson, checked
    FROM live_mixcut_viral_selling_points WHERE libraryId=? ORDER BY ordinal`).all(DETAIL_SOURCE.libraryId);
  if (!images.length || !library || !points.length) throw new Error('冻结详情页/卖点库缺失');
  return {
    schema: 't03-frozen-detail-pages/1',
    detailPages: {
      originProjectId: DETAIL_SOURCE.projectId,
      images: images.map(image => ({
        sourceName: image.sourceName,
        storagePath: image.storagePath,
        contentFingerprint: image.contentFingerprint,
        width: image.width,
        height: image.height,
        sortOrder: image.sortOrder,
      })),
      sourceFingerprint: library.sourceFingerprint,
    },
    sellingPoints: {
      originLibraryId: library.id,
      originProjectId: library.projectId,
      revision: library.revision,
      status: library.status,
      sourceFingerprint: library.sourceFingerprint,
      modelJson: JSON.parse(library.modelJson),
      reportJson: JSON.parse(library.reportJson),
      canonicalSha256: sha256Json(points.map(point => [point.ordinal, point.title, point.factText, point.detail, point.evidence, point.limitsJson, point.checked])),
      points,
    },
  };
}

/**
 * 组内固定的方法版本与调度：跑之前写死，四组完全一致（除模型与 dynamicGrid）。
 * 版本号从生产代码常量读取，避免手抄过期。
 */
export async function freezeMethodVersions() {
  const analysis = await import('../../../lib/media-core/adapters/video-analysis.ts');
  const materialNotes = await fs.promises.readFile(path.join(REPO_ROOT, 'lib', 'live-mixcut', 'formula', 'material-notes.ts'), 'utf8');
  const promptVersion = /const promptVersion = '([^']+)'/u.exec(materialNotes)?.[1] ?? null;
  const folders = await fs.promises.readFile(path.join(REPO_ROOT, 'lib', 'live-mixcut', 'formula', 'material-folders.ts'), 'utf8');
  return {
    schema: 't03-frozen-method-versions/1',
    boundary: analysis.VIDEO_BOUNDARY_ANALYSIS_METHOD,
    boundaryReview: analysis.VIDEO_BOUNDARY_REVIEW_METHOD,
    analysisPromptVersion: promptVersion,
    folders: /FORMULA_MATERIAL_FOLDER_METHOD = '([^']+)'/u.exec(folders)?.[1] ?? null,
    grid: 'material-vision-grid/1',
    scheduling: {
      maxAnalysisConcurrency: 4,
      visionTimeoutMs: 180000,
      speechTimeoutMs: 600000,
      rateLimitDelaysMs: [2000, 10000, 30000],
      maxRunningRunsPerModel: 2,
    },
    providers: {
      gpt: { providerId: 'gpt', model: PROVIDER_MODELS.gpt, executionScope: 'company', apiStyle: 'openai-compatible', maxTokens: 16384 },
      deepseek: { providerId: 'deepseek', model: PROVIDER_MODELS.deepseek, executionScope: 'company', apiStyle: 'openai-compatible', maxTokens: 16384 },
    },
    litellm: { isolatedInstancePort: 4011, productionInstancePort: 4001, deepSeekRoute: 'DeepSeek-V4-1-Flash-OpenAi → openai/DeepSeek-V4-1-Flash-OpenAi @ 公司网关' },
  };
}

export function openLiveDb() {
  return new Database(LIVE_DB, { readonly: true, fileMustExist: true });
}

export function ensureDirs() {
  for (const dir of [FROZEN_DIR, DOCS_FROZEN_DIR]) fs.mkdirSync(dir, { recursive: true });
}

export function publishFrozen(fileName, value) {
  const written = writeJson(path.join(FROZEN_DIR, fileName), value);
  writeJson(path.join(DOCS_FROZEN_DIR, fileName), value);
  return written;
}

export { writeJson, readJson, DATA_ROOT };
