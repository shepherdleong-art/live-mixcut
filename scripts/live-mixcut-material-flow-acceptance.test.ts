import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';
import Database from 'better-sqlite3';

register('./typescript-extension-loader.mjs', import.meta.url);

/**
 * 票 06：升级兼容、完整流程与实拍验收交接。
 *
 * 最高层主边界：真实临时数据根、真实 SQLite、真实 FFmpeg 媒体、真实 Web/桌面回环路由；
 * 画面、文本归类和原声服务使用可控替身并记录调用次数。
 *
 * 两段证据严格分开：
 * 1) 可控服务完整主线（本文件前半段）。
 * 2) v17 旧库升级兼容（本文件后半段）。
 *
 * 真实收费模型、真实代表性素材入出点与人工观感不在本测试内执行，见
 * docs/verification/material-usage-effective-ranges.md。
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'material-flow-acceptance-'));
const mediaRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'material-flow-media-'));
const legacyRoot = path.join(root, 'legacy-runtime');
const secret = '{{SECRET_t06flow01}}';
const previousRoot = process.env.CREATIVE_STUDIO_DATA_ROOT;
const previousDesktop = process.env.CREATIVE_STUDIO_DESKTOP;
const previousSecret = process.env.CREATIVE_STUDIO_DESKTOP_SECRET;
const previousAsrUrl = process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
const previousAsrKey = process.env.FINAL_EDIT_ALIGNMENT_API_KEY;
const previousAsrModel = process.env.FINAL_EDIT_ALIGNMENT_MODEL;
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DESKTOP = '1';
process.env.CREATIVE_STUDIO_DESKTOP_SECRET = secret;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
process.env.FINAL_EDIT_ALIGNMENT_BASE_URL = 'https://alignment.t06.invalid';
process.env.FINAL_EDIT_ALIGNMENT_API_KEY = 'fixture-key';
process.env.FINAL_EDIT_ALIGNMENT_MODEL = 'fixture-whisper';

const US = 1_000_000;
const STEP_US = 250_000;

const { NextRequest } = await import('next/server.js');
const projectRoutes = await import('../app/api/live-mixcut/projects/route.ts');
const linkedRoutes = await import('../app/api/desktop/import-linked/route.ts');
const folderRoutes = await import('../app/api/live-mixcut/batches/[id]/formula/material-folders/route.ts');
const materialViewRoutes = await import('../app/api/live-mixcut/batches/[id]/formula/material-view/route.ts');
const previewRoutes = await import('../app/api/live-mixcut/assets/[assetId]/preview/route.ts');
const relocateRoutes = await import('../app/api/desktop/relocate-linked/route.ts');
const { runFfmpeg } = await import('../lib/ffmpeg.ts');
const { closeDb, getDb } = await import('../lib/db.ts');
const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
const { computeFileSha256, listAssetSources, verifyAssetSources } = await import('../lib/live-mixcut/media-catalog.ts');
const { getFormulaMaterialIndex } = await import('../lib/live-mixcut/formula/material-bindings.ts');
const { readFormulaMaterialNotes, organizeFormulaMaterialNotes, cancelFormulaMaterialAnalysis, readFormulaMaterialProgress } =
  await import('../lib/live-mixcut/formula/material-notes.ts');
const { readFormulaMaterialFolderItem } =
  await import('../lib/live-mixcut/formula/material-folder-query.ts');
const { FORMULA_MATERIAL_FOLDER_IDS, FORMULA_MATERIAL_FOLDER_METHOD } =
  await import('../lib/live-mixcut/formula/material-folders.ts');
const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
const { saveFormulaMaterialDetails } = await import('../lib/live-mixcut/formula/material-details.ts');
const { readFormulaAssetRanges, saveFormulaAssetRanges } = await import('../lib/live-mixcut/formula/asset-ranges.ts');
const { formulaMaterialAnalysisGap, readFormulaMaterialAnalysis, listFormulaMaterialAnalyses } =
  await import('../lib/live-mixcut/formula/material-analysis.ts');
const { captureFormulaGenerationMaterialSnapshot } = await import('../lib/live-mixcut/formula/generation-materials.ts');
const { buildFormulaSchedulingMaterials } = await import('../lib/live-mixcut/formula/pipeline-v2.ts');
const { assignFormulaVoice } = await import('../lib/live-mixcut/scheduling/voice.ts');
const { arrangeFormulaTime } = await import('../lib/live-mixcut/scheduling/arrange-time.ts');
const { readViralMaterialCatalog, createViralMaterialSnapshot } = await import('../lib/live-mixcut/viral/material-catalog.ts');
const { captureFormulaSpeechService } = await import('../lib/live-mixcut/formula/speech-provider.ts');
const { verifyFormulaCandidate } = await import('../lib/live-mixcut/formula/candidate-media.ts');
const {
  readVideoEffectiveBoundary, videoEffectiveUsableRanges,
  VIDEO_BOUNDARY_ANALYSIS_METHOD, VIDEO_BOUNDARY_REVIEW_METHOD,
} = await import('../lib/media-core/adapters/video-analysis.ts');
const { getPreviewProxyRow, setBatchPreviewMode } = await import('../lib/live-mixcut/preview-proxy/store.ts');
const { prepareAssetPreviewProxy } = await import('../lib/live-mixcut/preview-proxy/generate.ts');

type Json = Record<string, unknown>;
interface Project { id: string; batchId: string }
interface Asset { assetId: string; bindingId: string; logicalCode: string; contentFingerprint: string; filePath: string; durationUs: number }

let project: Project;
let legacyDb: Database.Database | null = null;

function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk as Buffer));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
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

async function readJson(response: Response): Promise<Json> {
  return await response.json() as Json;
}

async function linkedImport(filePath: string): Promise<Json> {
  const response = await linkedRoutes.POST(new NextRequest('http://localhost/api/desktop/import-linked', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-creative-studio-desktop-secret': secret,
    },
    body: JSON.stringify({ projectId: project.id, batchId: project.batchId, filePaths: [filePath] }),
  }));
  assert.equal(response.status, 200, `原路径登记失败：${response.status}`);
  return await readJson(response);
}

function bindingsOf(assetId: string) {
  return getFormulaMaterialIndex(getDb(), project.id, project.batchId).bindings.filter(item => item.assetId === assetId);
}

function linkedSources(assetId: string) {
  return listAssetSources(getDb(), assetId).filter(source => source.sourceKind === 'linked');
}

function viewItem(assetId: string) {
  return readFormulaMaterialView(getDb(), project.id, project.batchId).items.find(item => item.assetId === assetId)!;
}

async function folderRoute(folder: string): Promise<Json> {
  const response = await folderRoutes.GET(new NextRequest(
    `http://localhost/api/live-mixcut/batches/${project.batchId}/formula/material-folders?projectId=${encodeURIComponent(project.id)}&folder=${encodeURIComponent(folder)}`,
  ), { params: Promise.resolve({ id: project.batchId }) });
  assert.equal(response.status, 200, `文件夹 ${folder} 读取失败：${response.status}`);
  return await readJson(response);
}

async function patchFolders(assetId: string, folders: string[]): Promise<Json> {
  const current = readFormulaMaterialFolderItem(getDb(), project.id, project.batchId, assetId);
  const response = await folderRoutes.PATCH(new NextRequest(
    `http://localhost/api/live-mixcut/batches/${project.batchId}/formula/material-folders?projectId=${encodeURIComponent(project.id)}`,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ assetId, folders, expectedRevision: current.foldersRevision }),
    },
  ), { params: Promise.resolve({ id: project.batchId }) });
  assert.equal(response.status, 200, `用途保存失败：${response.status}`);
  return await readJson(response);
}

async function previewResponse(assetId: string, range?: string): Promise<Response> {
  return await previewRoutes.GET(new NextRequest(
    `http://localhost/api/live-mixcut/assets/${assetId}/preview?projectId=${encodeURIComponent(project.id)}`,
    { headers: range ? { range } : {} },
  ), { params: Promise.resolve({ assetId }) });
}

async function relocate(body: unknown): Promise<Response> {
  return await relocateRoutes.POST(new NextRequest('http://localhost/api/desktop/relocate-linked', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-creative-studio-desktop-secret': secret,
    },
    body: JSON.stringify(body),
  }));
}

function framesFor(durationUs: number) {
  return Array.from({ length: Math.floor(durationUs / STEP_US) + 1 },
    (_, index) => ({ index: index + 1, timeUs: index * STEP_US }));
}

interface AnalysisSpec {
  summary: string; durationUs: number; raw: unknown; folders: string[];
  action?: {
    description: string; seen: boolean; kind: 'discrete' | 'continuous';
    startUs: number; doneUs: number | null; endUs: number; prepUs: [number, number] | null;
    reason: string; stepUs: number;
  };
  speechObservation?: { onCamera: 'yes' | 'no' | 'unknown'; reason: string };
}

function buildAnalysis(spec: AnalysisSpec) {
  const frames = framesFor(spec.durationUs);
  const firstFrameUs = frames[0]?.timeUs ?? 0;
  const lastFrameUs = frames[frames.length - 1]?.timeUs ?? 0;
  const frameCoverage = {
    frameCount: frames.length, firstFrameUs, lastFrameUs,
    frameTimesUs: frames.map(frame => frame.timeUs),
    firstDecodableUs: firstFrameUs, lastDecodableUs: lastFrameUs,
    coversFirst: true, coversLast: true,
    stepUs: STEP_US, maxGapUs: STEP_US, problems: [],
  };
  const boundary = readVideoEffectiveBoundary(spec.raw, frames, spec.durationUs, STEP_US, frameCoverage);
  return {
    method: VIDEO_BOUNDARY_ANALYSIS_METHOD,
    durationUs: spec.durationUs,
    frameStepUs: STEP_US,
    frameCoverage,
    summary: spec.summary,
    sellingPoints: [],
    semanticTags: [],
    qualityIssues: [],
    coverFrameTimesUs: [],
    usableRanges: videoEffectiveUsableRanges(boundary),
    scenes: [{ startUs: 0, endUs: spec.durationUs, description: spec.summary, labels: [], qualityScore: 1 }],
    boundary,
    ...(spec.action ? { action: spec.action } : {}),
    folders: spec.folders,
    foldersMethod: FORMULA_MATERIAL_FOLDER_METHOD,
    speechObservation: spec.speechObservation ?? { onCamera: 'no' as const, reason: '画面里没有对镜说话' },
  };
}

const counters = { analyze: 0, classify: 0, review: 0, speech: 0, unexpectedFetch: 0 };
const originalFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.includes('/audio/transcriptions')) {
    counters.speech += 1;
    return new Response(JSON.stringify({
      text: '这款真舒服',
      words: [
        { word: '这款', start: 0.2, end: 0.6 },
        { word: '真舒服', start: 0.62, end: 1.6 },
      ],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  counters.unexpectedFetch += 1;
  throw new Error(`验收测试不允许外部请求：${url}`);
}) as typeof fetch;

const specs = new Map<string, AnalysisSpec>();
const specOverrides = new Map<string, Partial<AnalysisSpec>>();

const model = {
  id: 'fixture-acceptance-vision',
  name: '验收可控画面模型',
  model: 'fixture/acceptance-1',
  async analyze(input: { assetId: string }) {
    counters.analyze += 1;
    const spec = { ...specs.get(input.assetId)!, ...(specOverrides.get(input.assetId) ?? {}) };
    return buildAnalysis(spec);
  },
  async classify() {
    counters.classify += 1;
    return { folders: [], reason: '缓存文字归类替身' };
  },
  async reviewBoundary(input: {
    durationUs: number; boundary: { status: string; startUs: number | null; endUs: number | null };
  }) {
    counters.review += 1;
    // 初判整段可以确认整段；合法的部分区间只确认、不扩大，和生产规则一致。
    const confirmsEntire = input.boundary.status === 'model_entire';
    const status = confirmsEntire ? 'reviewed_entire' : 'reviewed_partial';
    const startUs = confirmsEntire ? 0 : input.boundary.startUs;
    const endUs = confirmsEntire ? Math.round(input.durationUs) : input.boundary.endUs;
    return {
      ...input.boundary,
      status,
      startUs,
      endUs,
      evidence: { startReason: '首帧已进入正式画面', endReason: '尾帧仍在正式内容', startEvidence: [], endEvidence: [], usedAudioEvidence: !confirmsEntire, reviewed: true },
      corrections: [],
      review: {
        method: VIDEO_BOUNDARY_REVIEW_METHOD, status: 'reviewed', kind: confirmsEntire ? 'entire' : 'partial', reason: '复核确认',
        evidence: { startReason: '', endReason: '', startEvidence: [], endEvidence: [] },
        audio: { used: !confirmsEntire, cueCount: confirmsEntire ? 0 : 1 },
        before: { status: input.boundary.status, startUs: input.boundary.startUs, endUs: input.boundary.endUs },
        after: { status, startUs, endUs },
        request: { images: 24, headWindowUs: [0, 0], tailWindowUs: [0, 0], frameTimesUs: [],
          coverage: { frameCount: 24, firstFrameUs: 0, lastFrameUs: input.durationUs,
            frameTimesUs: Array.from({ length: 24 }, (_, index) => Math.round(index * input.durationUs / 23)),
            firstDecodableUs: 0, lastDecodableUs: input.durationUs,
            coversFirst: true, coversLast: true, stepUs: STEP_US, maxGapUs: STEP_US, problems: [] } },
      },
    };
  },
};

function resetCounters(): void {
  counters.analyze = 0;
  counters.classify = 0;
  counters.review = 0;
  counters.speech = 0;
}

async function explicitAnalyze(bindingIds?: string[]) {
  const revision = readFormulaMaterialNotes(getDb(), project.id, project.batchId).revision;
  return await organizeFormulaMaterialNotes(getDb(), project.id, project.batchId,
    { expectedRevision: revision, ...(bindingIds ? { bindingIds } : {}) }, model as never);
}

async function videoFile(name: string, color: string, seconds = 4, audio = false): Promise<string> {
  const file = path.join(mediaRoot, name);
  const args = ['-f', 'lavfi', '-i', `color=${color}:s=96x160:r=25:d=${seconds}`];
  if (audio) args.push('-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${seconds}`);
  args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p');
  if (audio) args.push('-c:a', 'aac', '-shortest');
  args.push('-y', file);
  await runFfmpeg(args);
  return file;
}

try {
  // ---------------------------------------------------------------------------
  // 0. 正式项目/批次与真实媒体夹具。
  // ---------------------------------------------------------------------------
  project = (await readJson(await projectRoutes.POST(new NextRequest('http://localhost/api/live-mixcut/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ storeCode: 'K店', productCode: 'T06ACCEPT', editorName: '验收' }),
  })))).project as unknown as Project;
  project.batchId = createBatchProduction(getDb(), project.id, '完整流程验收', undefined, { planningMode: 'formula' });
  assert.equal((await checkBatchProductionReadiness({ db: getDb(), ...schemaUpgradeRuntimePaths(root) })).available, true);
  assert.equal(FORMULA_MATERIAL_FOLDER_IDS.length, 8);

  // 真实超过 256 MiB 的可解码原片，只生成一次。
  const largeDirectory = path.join(mediaRoot, 'camera-card');
  fs.mkdirSync(largeDirectory, { recursive: true });
  const largePath = path.join(largeDirectory, 'IMG_20261114_093500.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30',
    '-vf', 'noise=alls=100:allf=t+u', '-t', '8',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '0', '-pix_fmt', 'yuv420p', '-y', largePath]);
  const largeSize = fs.statSync(largePath).size;
  assert.ok(largeSize > 256 * 1024 * 1024, `大文件夹具必须超过 256 MiB，实际 ${largeSize}`);
  const largeHashBefore = await sha256File(largePath);
  console.log(`material-flow-acceptance: 大文件 ${(largeSize / 1024 / 1024).toFixed(1)} MiB sha256=${largeHashBefore}`);
  const largeStatBefore = fs.statSync(largePath);
  const largeListingBefore = snapshotDirectory(largeDirectory);

  const openingPath = await videoFile('G1_氛围开场.mp4', '0x406080');
  const manualPath = await videoFile('P2_体验过程.mp4', '0x806040');
  const fillerPath = await videoFile('S2_补镜.mp4', '0x408060');
  const relocatePath = await videoFile('G3_重新定位.mp4', '0x604080');
  const proxyPath = await videoFile('P4_代理预览.mov', '0x804060');
  const voicePath = await videoFile('VO1_口播_这款真舒服.mov', '0x608040', 4, true);

  async function importAsset(filePath: string): Promise<Asset> {
    const receipt = await linkedImport(filePath);
    assert.equal((receipt.receipts as Json[])[0].status, 'imported');
    const assetId = (receipt.assetIds as string[])[0];
    const binding = bindingsOf(assetId)[0];
    return { assetId, bindingId: binding.id, logicalCode: binding.logicalCode!,
      contentFingerprint: binding.contentFingerprint, filePath, durationUs: 4 * US };
  }

  // ---------------------------------------------------------------------------
  // 1. 桌面原路径登记 >256 MiB：稳定身份、编号、绑定、原片不变。
  // ---------------------------------------------------------------------------
  const largeReceipt = await linkedImport(largePath);
  assert.equal((largeReceipt.receipts as Json[])[0].status, 'imported');
  assert.equal(JSON.stringify(largeReceipt).includes(mediaRoot), false, '回执不能泄露绝对路径');
  const largeAssetId = (largeReceipt.assetIds as string[])[0];
  const largeBinding = bindingsOf(largeAssetId)[0];
  assert.equal(largeBinding.logicalCode, 'M1', '原始文件名素材取得稳定软件编号');
  assert.equal(largeBinding.sourcePath, 'IMG_20261114_093500.mp4');
  assert.equal(largeBinding.available, true);
  const largeSource = linkedSources(largeAssetId)[0];
  assert.equal(largeSource.locationJson.kind, 'linked');
  assert.ok(largeSource.lastVerifiedIdentityJson, '登记时持久化完整核验身份');
  assert.equal(await sha256File(largePath), largeHashBefore, '登记不能修改原片内容');
  const largeStatAfter = fs.statSync(largePath);
  assert.equal(largeStatAfter.size, largeStatBefore.size);
  assert.equal(largeStatAfter.mtimeMs, largeStatBefore.mtimeMs);
  assert.deepEqual(snapshotDirectory(largeDirectory), largeListingBefore, '原片目录不能出现任何衍生物');
  assert.equal(fs.existsSync(path.join(root, 'storage', 'live-mixcut', 'media', project.id)), false,
    '原路径登记不能复制托管副本');

  const openingAsset = await importAsset(openingPath);
  const manualAsset = await importAsset(manualPath);
  const fillerAsset = await importAsset(fillerPath);
  const relocateAsset = await importAsset(relocatePath);
  const proxyAsset = await importAsset(proxyPath);
  const voiceAsset = await importAsset(voicePath);
  assert.deepEqual([largeBinding.logicalCode, openingAsset.logicalCode, manualAsset.logicalCode,
    fillerAsset.logicalCode, relocateAsset.logicalCode, proxyAsset.logicalCode, voiceAsset.logicalCode],
  ['M1', 'G1', 'P2', 'S2', 'G3', 'P4', 'VO1']);
  const largeAsset: Asset = { assetId: largeAssetId, bindingId: largeBinding.id, logicalCode: 'M1',
    contentFingerprint: largeBinding.contentFingerprint, filePath: largePath, durationUs: 8 * US };

  // 同内容不同路径复用身份（验收主线里的去重证据）。
  const duplicateDirectory = path.join(mediaRoot, 'backup');
  fs.mkdirSync(duplicateDirectory, { recursive: true });
  const duplicatePath = path.join(duplicateDirectory, 'G1_氛围开场-copy.mp4');
  fs.copyFileSync(openingPath, duplicatePath);
  const duplicateReceipt = await linkedImport(duplicatePath);
  assert.equal((duplicateReceipt.assetIds as string[])[0], openingAsset.assetId, '同内容不同路径复用素材身份');
  assert.ok(linkedSources(openingAsset.assetId).length >= 2, '新增来源可追溯');

  // ---------------------------------------------------------------------------
  // 2. 显式分析：八类用途（含氛围开头）、正片边界、首尾复核、原声引用落库。
  // ---------------------------------------------------------------------------
  specs.set(largeAsset.assetId, {
    summary: '客厅整体空间与产品就位，适合平和开场', durationUs: 8 * US, folders: ['atmosphere_opening', 'selling_process'],
    raw: { kind: 'entire', startEvidence: ['构图已就位'], endEvidence: ['正式展示结束'], reason: '全程正式内容' },
  });
  specs.set(openingAsset.assetId, {
    summary: '产品整体外观与空间氛围', durationUs: 4 * US, folders: ['atmosphere_opening', 'hook_opening'],
    raw: { kind: 'partial', startFrame: 5, endFrame: 13, startEvidence: ['产品完整入画'], endEvidence: ['正式展示完成'], reason: '' },
  });
  specs.set(manualAsset.assetId, {
    summary: '人物体验产品细节', durationUs: 4 * US, folders: ['experience_process'],
    raw: { kind: 'partial', startFrame: 5, endFrame: 13, startEvidence: ['正式表演开始'], endEvidence: ['正式内容结束'], reason: '' },
    action: { description: '手按产品', seen: true, kind: 'discrete', startUs: 1_000_000, doneUs: 2_900_000,
      endUs: 3_100_000, prepUs: null, reason: '手已经按下去', stepUs: STEP_US },
  });
  specs.set(voiceAsset.assetId, {
    summary: '人物对镜头说使用感受', durationUs: 4 * US, folders: ['speech_opening'],
    raw: { kind: 'partial', startFrame: 3, endFrame: 14, startEvidence: ['人物开始对镜'], endEvidence: ['说完退出'], reason: '' },
    speechObservation: { onCamera: 'yes', reason: '画面明确对镜说话' },
  });
  specs.set(fillerAsset.assetId, {
    summary: '补镜与片尾全景', durationUs: 4 * US, folders: ['promo_ending', 'atmosphere_ending'],
    raw: { kind: 'partial', startFrame: 5, endFrame: 13, startEvidence: ['正式画面'], endEvidence: ['正式结束'], reason: '' },
  });
  specs.set(relocateAsset.assetId, {
    summary: '痛点场景演示', durationUs: 4 * US, folders: ['pain_opening'],
    raw: { kind: 'partial', startFrame: 5, endFrame: 13, startEvidence: ['正式内容开始'], endEvidence: ['正式内容结束'], reason: '' },
  });
  specs.set(proxyAsset.assetId, {
    summary: '细节运镜', durationUs: 4 * US, folders: [],
    raw: { kind: 'partial', startFrame: 5, endFrame: 13, startEvidence: ['产品就位'], endEvidence: ['运镜结束'], reason: '' },
  });

  const voiceHashBefore = await computeFileSha256(voicePath);
  const beforeAnalysis = snapshotDirectory(mediaRoot);
  setBatchPreviewMode(getDb(), project.id, project.batchId, 'enabled');
  resetCounters();
  const notes = await explicitAnalyze([
    largeAsset.bindingId, openingAsset.bindingId, manualAsset.bindingId, fillerAsset.bindingId,
    relocateAsset.bindingId, proxyAsset.bindingId, voiceAsset.bindingId,
  ]);
  assert.equal(notes.run?.state, 'completed', `显式分析失败：${JSON.stringify(notes.run?.errors)}`);
  const sidecar = getPreviewProxyRow(getDb(), project.id, voiceAsset.assetId);
  const otherProxy = getPreviewProxyRow(getDb(), project.id, proxyAsset.assetId);
  assert.ok(sidecar?.status === 'ready' && otherProxy?.status === 'ready');
  const generated = new Set([sidecar, otherProxy].map(row => path.relative(mediaRoot, row.proxyPath)));
  assert.deepEqual(snapshotDirectory(mediaRoot).filter(row => !generated.has(row.relative)), beforeAnalysis);
  assert.equal(counters.analyze, 7, '显式分析只对七条素材各调用一次画面模型');
  assert.equal(counters.review, 0,
    'the retired reviewBoundary adapter is not called by the explicit analysis run');
  assert.equal(counters.speech, 1, '仅口播素材调用一次可控原声识别');
  assert.equal(counters.unexpectedFetch, 0, '不能调用任何真实收费服务');

  const largeView = viewItem(largeAsset.assetId);
  assert.equal(largeView.analysis?.boundary?.status, 'automatic');
  assert.deepEqual([largeView.usableInUs, largeView.usableOutUs], [US, 7 * US]);
  assert.equal(largeView.analysis?.boundary?.evidence.reviewed, false,
    'the direct legacy-compatible call does not claim a Luna review');
  assert.deepEqual(largeView.folders, ['atmosphere_opening', 'selling_process'], '八类用途落库');
  const voiceView = viewItem(voiceAsset.assetId);
  assert.equal(voiceView.voiceOver, true);
  assert.equal(voiceView.speechReference?.source, 'source_speech');
  assert.equal(voiceView.speechReference?.text, '这款真舒服');
  assert.equal(voiceView.speechReference?.inUs, 0, '原声开头按实际说话前 0.2 秒并夹到 0');
  assert.equal(voiceView.speechReference?.outUs, 1_800_000, '原声结尾按实际说话后 0.2 秒');
  const analysed = listFormulaMaterialAnalyses(getDb(), project.id);
  assert.equal(analysed.size, 7, '七条现行方法分析都已落库');
  assert.equal(analysed.get(largeAsset.contentFingerprint)?.analysis.foldersMethod, FORMULA_MATERIAL_FOLDER_METHOD);

  // 旧词表缓存补归类：只发文字替身，不重新抽帧、不重复看画面。
  const collectionId = (getDb().prepare('SELECT id FROM live_mixcut_formula_collections WHERE batchId=?')
    .get(project.batchId) as { id: string }).id;
  getDb().prepare(`UPDATE live_mixcut_formula_material_folder_classifications SET method='folders/1'
    WHERE collectionId=? AND assetId=?`).run(collectionId, proxyAsset.assetId);
  resetCounters();
  await explicitAnalyze([proxyAsset.bindingId]);
  assert.equal(counters.analyze, 0, '缓存补归类不能重新抽帧');
  assert.equal(counters.classify, 1, '旧词表只发起一次文字归类');
  assert.equal(counters.review, 0, '边界已完整时不重复复核');
  assert.equal(counters.speech, 0, '非口播素材不重新识别原声');
  assert.deepEqual(viewItem(proxyAsset.assetId).folders, []);
  assert.equal(viewItem(proxyAsset.assetId).classification?.source, 'cached_observation');
  assert.equal(viewItem(proxyAsset.assetId).classification?.method, FORMULA_MATERIAL_FOLDER_METHOD);

  // ---------------------------------------------------------------------------
  // 3. 八类文件夹浏览、计数去重、人工纠错/清空。
  // ---------------------------------------------------------------------------
  const allFolders = await folderRoute('all');
  const counts = allFolders.counts as { all: number; uncategorized: number; folders: Record<string, number> };
  assert.equal(counts.all, 7, '素材身份去重计数');
  assert.equal(counts.uncategorized, 1, '没有用途证据的素材仍在未分类');
  assert.deepEqual(counts.folders, {
    hook_opening: 1, pain_opening: 1, speech_opening: 1, atmosphere_opening: 2,
    selling_process: 1, experience_process: 1, promo_ending: 1, atmosphere_ending: 1,
  });
  const atmosphereItems = (await folderRoute('atmosphere_opening')).items as Array<{ assetId: string; folders: string[] }>;
  assert.deepEqual(atmosphereItems.map(item => item.assetId).sort(), [largeAsset.assetId, openingAsset.assetId].sort());
  assert.equal(atmosphereItems.every(item => item.folders.includes('atmosphere_opening')), true);
  assert.equal((await folderRoute('uncategorized')).total, 1);

  // 人工纠错：钩子开头改掉；另一条人工清空并进入未分类。
  const corrected = await patchFolders(openingAsset.assetId, ['atmosphere_opening']);
  assert.deepEqual(corrected.folders, ['atmosphere_opening']);
  assert.equal(corrected.foldersOrigin, 'manual');
  const cleared = await patchFolders(relocateAsset.assetId, []);
  assert.deepEqual(cleared.folders, [], '显式空数组表示人工清空');
  assert.equal(cleared.foldersOrigin, 'manual');
  const afterCorrection = await folderRoute('all');
  const correctedCounts = afterCorrection.counts as { all: number; uncategorized: number; folders: Record<string, number> };
  assert.equal(correctedCounts.all, 7);
  assert.equal(correctedCounts.uncategorized, 2, '人工清空进入未分类');
  assert.equal(correctedCounts.folders.hook_opening, 0);
  assert.equal(correctedCounts.folders.pain_opening, 0);
  assert.equal(correctedCounts.folders.atmosphere_opening, 2);

  // 写文案 / AI 排序读取同一份八类用途。
  const catalog = readViralMaterialCatalog(getDb(), project.id, project.batchId);
  assert.equal(catalog.items.length, 7, '同一素材多个用途/来源仍只给一个候选');
  const openingCatalog = catalog.items.find(item => item.logicalCode === 'G1')!;
  assert.deepEqual(openingCatalog.folders, ['atmosphere_opening'], '写文案与配镜输入读到氛围开头');
  const snapshotForCopy = createViralMaterialSnapshot(catalog);
  assert.deepEqual(snapshotForCopy.items.find(item => item.logicalCode === 'G1')?.folders, ['atmosphere_opening']);

  // ---------------------------------------------------------------------------
  // 4. 人工有效片段/说明/用途优先；重分析不覆盖。
  // ---------------------------------------------------------------------------
  const rangesBefore = readFormulaAssetRanges(getDb(), project.id, project.batchId);
  const openingRangeItem = rangesBefore.items.find(item => item.assetId === openingAsset.assetId)!;
  await saveFormulaAssetRanges(getDb(), project.id, project.batchId, {
    assetId: openingAsset.assetId, contentFingerprint: openingAsset.contentFingerprint ?? openingRangeItem.contentFingerprint,
    expectedInputRevision: rangesBefore.inputRevision, expectedRangeRevision: 0, confirmed: true,
    ranges: [{ inUs: 500_000, outUs: 2_500_000, label: '人工确认范围' }],
  } as never);
  const openingNoteBefore = readFormulaMaterialNotes(getDb(), project.id, project.batchId)
    .items.find(item => item.bindingId === openingAsset.bindingId)!;
  await saveFormulaMaterialDetails(getDb(), project.id, project.batchId, {
    assetId: openingAsset.assetId,
    profile: { bindingId: openingAsset.bindingId, expectedProfileId: openingNoteBefore.profile?.id ?? null,
      description: '人工确认的氛围开头说明' },
  });
  assert.deepEqual([viewItem(openingAsset.assetId).usableInUs, viewItem(openingAsset.assetId).usableOutUs],
    [520_000, 2_480_000], '人工有效片段优先，并按完整输出帧向内对齐预览');

  // 制造边界缺口：删掉该素材的分析，再用相反用途/说明重分析。
  const openingFingerprint = openingNoteBefore.source.contentFingerprint;
  getDb().prepare('DELETE FROM live_mixcut_formula_material_analysis WHERE projectId=? AND contentFingerprint=?')
    .run(project.id, openingFingerprint);
  specOverrides.set(openingAsset.assetId, { summary: 'AI 想改写的人工说明', folders: ['hook_opening'] });
  resetCounters();
  await explicitAnalyze([openingAsset.bindingId]);
  assert.equal(counters.analyze, 1, '重分析只补该素材的边界缺口');
  const protectedItem = viewItem(openingAsset.assetId);
  assert.deepEqual(protectedItem.folders, ['atmosphere_opening'], '重分析不覆盖人工用途');
  assert.equal(protectedItem.description, '人工确认的氛围开头说明', '重分析不覆盖人工说明');
  assert.deepEqual([protectedItem.usableInUs, protectedItem.usableOutUs], [520_000, 2_480_000],
    '重分析不覆盖人工区间；生效范围仍按完整帧对齐');
  assert.deepEqual(readViralMaterialCatalog(getDb(), project.id, project.batchId)
    .items.find(item => item.logicalCode === 'G1')?.folders, ['atmosphere_opening']);

  // ---------------------------------------------------------------------------
  // 5. 升级/刷新/浏览/改分类不调用模型；只有显式分析补缺口。
  // ---------------------------------------------------------------------------
  resetCounters();
  await checkBatchProductionReadiness({ db: getDb(), ...schemaUpgradeRuntimePaths(root) });
  await import('../lib/live-mixcut/formula/material-bindings.ts').then(module => module.refreshFormulaMaterialIndex(getDb(), project.id, project.batchId));
  await folderRoute('all');
  await folderRoute('atmosphere_opening');
  const viewResponse = await materialViewRoutes.GET(new NextRequest(
    `http://localhost/api/live-mixcut/batches/${project.batchId}/formula/material-view?projectId=${encodeURIComponent(project.id)}`,
  ), { params: Promise.resolve({ id: project.batchId }) });
  assert.equal(viewResponse.status, 200);
  await patchFolders(fillerAsset.assetId, ['promo_ending', 'atmosphere_ending']);
  await previewResponse(openingAsset.assetId);
  assert.deepEqual(counters, { analyze: 0, classify: 0, review: 0, speech: 0, unexpectedFetch: 0 },
    '升级、刷新、浏览、改分类、预览都不能调用模型');
  resetCounters();
  await explicitAnalyze();
  assert.deepEqual(counters, { analyze: 0, classify: 0, review: 0, speech: 0, unexpectedFetch: 0 },
    '没有缺口时显式分析也不调用模型');

  // 停止后续跑只补缺口：先取消一条进行中的分析，迟到结果不落库，再续跑只补它。
  const fillerNote = readFormulaMaterialNotes(getDb(), project.id, project.batchId)
    .items.find(item => item.bindingId === fillerAsset.bindingId)!;
  getDb().prepare('DELETE FROM live_mixcut_formula_material_analysis WHERE projectId=? AND contentFingerprint=?')
    .run(project.id, fillerNote.source.contentFingerprint);
  let releaseAnalyze!: () => void;
  let analyzeStarted!: () => void;
  const gate = new Promise<void>(resolve => { releaseAnalyze = resolve; });
  const started = new Promise<void>(resolve => { analyzeStarted = resolve; });
  const holdingModel = {
    id: 'fixture-acceptance-holding', name: '验收可控画面模型（停止）', model: 'fixture/acceptance-1',
    analyze: async () => {
      counters.analyze += 1;
      analyzeStarted();
      await gate;
      return buildAnalysis(specs.get(fillerAsset.assetId)!);
    },
  };
  const noteRevision = readFormulaMaterialNotes(getDb(), project.id, project.batchId).revision;
  const running = organizeFormulaMaterialNotes(getDb(), project.id, project.batchId,
    { expectedRevision: noteRevision, bindingIds: [fillerAsset.bindingId] }, holdingModel as never);
  await started;
  const progress = readFormulaMaterialProgress(getDb(), project.id, project.batchId);
  assert.equal(progress.run?.state, 'running');
  cancelFormulaMaterialAnalysis(getDb(), project.id, project.batchId,
    { expectedRevision: readFormulaMaterialNotes(getDb(), project.id, project.batchId).revision, runId: progress.run!.id });
  releaseAnalyze();
  await running;
  const cancelled = readFormulaMaterialNotes(getDb(), project.id, project.batchId);
  assert.equal(cancelled.run?.state, 'cancelled');
  assert.equal(readFormulaMaterialAnalysis(getDb(), project.id, fillerNote.source.contentFingerprint), null,
    '停止后的迟到结果不能落库');
  resetCounters();
  const resumed = await explicitAnalyze();
  assert.equal(resumed.run?.state, 'completed');
  assert.equal(counters.analyze, 1, '续跑只补被停止的那一条缺口');
  assert.equal(counters.review, 0, '已复核/合法边界不重复复核');
  assert.equal(viewItem(fillerAsset.assetId).analysis?.boundary?.status, 'automatic');

  // 同名不同内容：分别保留素材身份，不能互相覆盖。
  const sameNameDirA = path.join(mediaRoot, 'same-name-a');
  const sameNameDirB = path.join(mediaRoot, 'same-name-b');
  fs.mkdirSync(sameNameDirA, { recursive: true });
  fs.mkdirSync(sameNameDirB, { recursive: true });
  const sameNameA = await videoFile(path.join('same-name-a', 'G8_同名.mp4'), '0x301020');
  const sameNameB = await videoFile(path.join('same-name-b', 'G8_同名.mp4'), '0x203010');
  const sameReceiptA = await linkedImport(sameNameA);
  const sameReceiptB = await linkedImport(sameNameB);
  const sameAssetA = (sameReceiptA.assetIds as string[])[0];
  const sameAssetB = (sameReceiptB.assetIds as string[])[0];
  assert.notEqual(sameAssetA, sameAssetB, '同名不同内容必须是两份素材');
  assert.equal(bindingsOf(sameAssetA)[0].logicalCode, 'G8');
  assert.equal(bindingsOf(sameAssetB)[0].logicalCode, 'G8');
  assert.equal(linkedSources(sameAssetA).length, 1);
  assert.equal(linkedSources(sameAssetB).length, 1);

  // ---------------------------------------------------------------------------
  // 6. 预览代理在原片旁准备、Range 播放；正式来源仍是原片。
  // ---------------------------------------------------------------------------
  const proxyRootBefore = snapshotDirectory(mediaRoot);
  const proxyResponseOriginal = await previewResponse(openingAsset.assetId, 'bytes=0-99');
  assert.equal(proxyResponseOriginal.status, 206);
  assert.equal(proxyResponseOriginal.headers.get('x-preview-source'), 'original');
  assert.equal((await proxyResponseOriginal.arrayBuffer()).byteLength, 100);

  assert.equal((await prepareAssetPreviewProxy(getDb(), project.id, voiceAsset.assetId)).ok, true);
  const proxyPreview = await previewResponse(voiceAsset.assetId);
  assert.equal(proxyPreview.status, 200, `代理预览失败：${proxyPreview.status}`);
  assert.equal(proxyPreview.headers.get('x-preview-source'), 'proxy');
  assert.equal(proxyPreview.headers.get('x-preview-proxy-status'), 'ready');
  const proxyBytes = Buffer.from(await proxyPreview.arrayBuffer());
  assert.ok(proxyBytes.length > 0);
  const controlledProxy = sidecar.proxyPath;
  assert.equal(path.dirname(controlledProxy), path.join(path.dirname(voicePath), 'proxy'));
  assert.equal(await computeFileSha256(voicePath), voiceHashBefore);
  assert.deepEqual(snapshotDirectory(mediaRoot), proxyRootBefore, '播放复用分析时已准备的代理');
  const proxyRange = await previewResponse(voiceAsset.assetId, 'bytes=0-99');
  assert.equal(proxyRange.status, 206, '代理也必须支持 Range');
  assert.equal(proxyRange.headers.get('x-preview-source'), 'proxy');
  assert.equal((await proxyRange.arrayBuffer()).byteLength, 100);
  console.log(`material-flow-acceptance: 代理缓存 ${path.relative(root, controlledProxy).replaceAll(path.sep, '/')}，`
    + `直放 Range=${proxyResponseOriginal.status}/${proxyResponseOriginal.headers.get('x-preview-source')}，`
    + `代理 Range=${proxyRange.status}/${proxyRange.headers.get('x-preview-source')}`);

  // 正式候选只认 linked 原片，代理不在来源表。
  const candidateSources = listAssetSources(getDb(), voiceAsset.assetId);
  assert.equal(candidateSources.every(source => source.locationJson.kind === 'linked'), true, '代理不能进入来源表');
  assert.equal(candidateSources.some(source => JSON.stringify(source.locationJson).includes('cache/previews')), false);
  // 原路径登记按文件身份确定素材身份（不重算整文件哈希），核验要传素材自己的身份。
  const candidate = await verifyFormulaCandidate(
    getDb(), project.id, voiceAsset.assetId, voiceAsset.contentFingerprint,
    candidateSources.map(source => ({ id: source.id, location: source.locationJson })), new AbortController().signal,
  );
  assert.ok(candidate, '正式候选必须从健康 linked 原片核验');
  assert.equal(candidate!.location.kind, 'linked');

  // ---------------------------------------------------------------------------
  // 7. 原片离线提示；同内容重新定位恢复，不同内容失败。
  // ---------------------------------------------------------------------------
  const relocateSource = linkedSources(relocateAsset.assetId)[0];
  const relocatedPath = path.join(mediaRoot, 'relocation', 'G3_重新定位.mp4');
  fs.mkdirSync(path.dirname(relocatedPath), { recursive: true });
  fs.renameSync(relocatePath, relocatedPath);
  await verifyAssetSources(getDb(), relocateAsset.assetId);
  const offlineView = await materialViewRoutes.GET(new NextRequest(
    `http://localhost/api/live-mixcut/batches/${project.batchId}/formula/material-view?projectId=${encodeURIComponent(project.id)}`,
  ), { params: Promise.resolve({ id: project.batchId }) });
  const offlineBody = await readJson(offlineView);
  const offlineItem = (offlineBody.items as Json[]).find(item => item.assetId === relocateAsset.assetId)!;
  assert.equal(offlineItem.available, false, '原片离线必须明确提示');
  assert.equal((offlineItem.sources as Json[])[0].health, 'offline');

  const relocated = await relocate({ projectId: project.id, assetId: relocateAsset.assetId,
    sourceId: relocateSource.id, filePath: relocatedPath });
  assert.equal(relocated.status, 200, `同内容重新定位失败：${relocated.status}`);
  assert.equal(linkedSources(relocateAsset.assetId)[0].health, 'healthy');
  assert.equal(viewItem(relocateAsset.assetId).available, true);

  const differentPath = await videoFile('G3_不同内容.mp4', '0x123456');
  const rejected = await relocate({ projectId: project.id, assetId: relocateAsset.assetId,
    sourceId: relocateSource.id, filePath: differentPath });
  assert.equal(rejected.status, 409, '不同内容不能冒充旧素材');
  assert.match(String((await readJson(rejected)).message), /内容|一致/);

  // ---------------------------------------------------------------------------
  // 8. 排时间/生成快照只取有效片段：公式、替代、补镜、结尾和动作完成 +0.5 秒都不越界。
  // ---------------------------------------------------------------------------
  const snapshot = captureFormulaGenerationMaterialSnapshot(getDb(), project.id, project.batchId,
    captureFormulaSpeechService(), new Date().toISOString());
  const openingSnapshotItem = snapshot.view.items.find(item => item.assetId === openingAsset.assetId)!;
  assert.deepEqual([openingSnapshotItem.usableInUs, openingSnapshotItem.usableOutUs], [520_000, 2_480_000],
    '生成快照冻结人工有效片段');
  const manualSnapshotItem = snapshot.view.items.find(item => item.assetId === manualAsset.assetId)!;
  assert.equal(manualSnapshotItem.analysis?.boundary?.status, 'automatic');
  const request = { input: { materialSnapshot: snapshot } } as unknown as import('../lib/live-mixcut/formula/generation.ts').FormulaGenerationRequest;
  const selection = { slots: [
    { slotId: 'slot-g1', logicalCode: 'G1', assetId: openingAsset.assetId },
    { slotId: 'slot-p2', logicalCode: 'P2', assetId: manualAsset.assetId },
    { slotId: 'slot-s99', logicalCode: 'S99', assetId: null },
  ] } as unknown as import('../lib/live-mixcut/formula/selection.ts').FormulaSelection;
  const materials = buildFormulaSchedulingMaterials(getDb(), project.id, request, selection, new Map());
  const g1File = materials.find(material => material.logicalCode === 'G1')!.files[0]!;
  assert.deepEqual([g1File.usableInUs, g1File.usableOutUs], [520_000, 2_480_000],
    '排时间只向人工有效片段内对齐完整 25 fps 帧');
  const p2File = materials.find(material => material.logicalCode === 'P2')!.files[0]!;
  const p2OutUs = 3 * US;
  assert.deepEqual([p2File.usableInUs, p2File.usableOutUs], [US, p2OutUs]);
  assert(p2OutUs < 3 * US + Math.round(STEP_US / 2),
    'action completion padding cannot extend beyond the effective boundary');
  assert.equal(p2File.action?.doneUs, 2_900_000, '动作打点随生成冻结');

  const plan = assignFormulaVoice({
    script: { scriptNumber: '1', copyIndex: 1,
      lines: ['这一段配音比画面长。', '第二行画面。', '第三行画面。', '最后一行放片尾。'],
      codes: ['G1', 'P2', 'S99'] },
    materials, judgment: null, voiceMode: 'narration',
  });
  assert.equal(plan.missingCodes.includes('S99'), true);
  const timeline = arrangeFormulaTime({
    plan, materials, judgment: null, scriptNumber: '1', copyIndex: 1,
    narrations: [
      { lineIndex: 0, text: '这一段配音比画面长。', durationUs: 4 * US, words: [] },
      { lineIndex: 1, text: '第二行画面。', durationUs: 1 * US, words: [] },
      { lineIndex: 2, text: '第三行画面。', durationUs: 1 * US, words: [] },
      { lineIndex: 3, text: '最后一行放片尾。', durationUs: 2 * US, words: [] },
    ],
  });
  assert.ok(timeline.clips.some(clip => clip.kind === 'substitute'), '缺号必须用替代镜头完成');
  assert.ok(timeline.clips.some(clip => clip.kind === 'filler' && clip.fillerCause === 'overflow'), '配音比画面长时必须补镜');
  assert.ok(timeline.clips.some(clip => clip.kind === 'filler' && clip.fillerCause === 'ending'), '最后一行要放片尾');
  const filesByAsset = new Map(materials.flatMap(material => material.files).map(file => [file.assetId, file]));
  for (const clip of timeline.clips) {
    const file = filesByAsset.get(clip.assetId);
    if (!file) continue;
    assert.ok(clip.sourceInUs >= file.usableInUs - 40_000,
      `${clip.logicalCode} 起点 ${clip.sourceInUs} 早于有效片段 ${file.usableInUs}`);
    assert.ok(clip.sourceOutUs <= file.usableOutUs + 40_000,
      `${clip.logicalCode} 终点 ${clip.sourceOutUs} 越过有效片段 ${file.usableOutUs}`);
  }
  const p2Clip = timeline.clips.find(clip => clip.logicalCode === 'P2')!;
  assert.ok(p2Clip.sourceOutUs <= p2OutUs + 40_000, '动作完成 +0.5 秒不能越过正片终点');
  const g1Clip = timeline.clips.find(clip => clip.logicalCode === 'G1')!;
  assert.ok(g1Clip.sourceOutUs <= 2_500_000 + 40_000, '公式镜头不越人工有效片段');

  // 代理不是正式来源：排时间素材只来自 linked 原片。
  for (const material of materials) {
    for (const file of material.files) {
      assert.equal(listAssetSources(getDb(), file.assetId).every(source => source.locationJson.kind === 'linked'), true);
    }
  }

  // 重启回读：身份、编号、编号绑定、用途、人工说明/区间、边界和原声引用都保留。
  closeDb();
  assert.equal(bindingsOf(openingAsset.assetId)[0].logicalCode, 'G1');
  assert.equal(linkedSources(openingAsset.assetId).length, 2, '重启后同内容多来源仍保留');
  const restartedOpening = viewItem(openingAsset.assetId);
  assert.deepEqual(restartedOpening.folders, ['atmosphere_opening']);
  assert.equal(restartedOpening.description, '人工确认的氛围开头说明');
  assert.deepEqual([restartedOpening.usableInUs, restartedOpening.usableOutUs], [520_000, 2_480_000]);
  assert.equal(viewItem(largeAsset.assetId).analysis?.boundary?.status, 'automatic');
  assert.equal(viewItem(voiceAsset.assetId).speechReference?.text, '这款真舒服');

  console.log('material-flow-acceptance: 原路径大文件登记、八类分析/纠错、人工优先、零隐式模型调用、停止续跑、代理与重新定位、排时间边界、重启回读通过');

  // ---------------------------------------------------------------------------
  // 9. v17 旧库升级兼容：身份/绑定/编号/平台/用途/说明/区间/原声/运行记录/冻结快照。
  // ---------------------------------------------------------------------------
  const legacyDbPath = path.join(root, 'legacy-v17.db');
  legacyDb = new Database(legacyDbPath);
  legacyDb.pragma('foreign_keys=ON');
  legacyDb.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('legacy','旧库');");
  const legacyDatabase = legacyDb;
  const { readLiveMixcutAppliedVersions } = await import('../lib/live-mixcut/schema.ts');
  const { LEGACY_LIVE_MIXCUT_MIGRATIONS } = await import('./fixtures/legacy-live-mixcut-schema.ts');
  const { seedLiveMixcutProjects } = await import('./live-mixcut-test-helpers.ts');
  legacyDatabase.exec('CREATE TABLE live_mixcut_schema_migrations (version INTEGER PRIMARY KEY, appliedAt TEXT NOT NULL)');
  legacyDatabase.transaction(() => {
    for (const migration of LEGACY_LIVE_MIXCUT_MIGRATIONS) {
      legacyDatabase.exec(migration.sql);
      legacyDatabase.prepare('INSERT INTO live_mixcut_schema_migrations (version, appliedAt) VALUES (?, ?)')
        .run(migration.version, '2026-11-10T00:00:00.000Z');
    }
  }).immediate();
  const legacyOptions = { db: legacyDatabase, ...schemaUpgradeRuntimePaths(legacyRoot) };
  seedLiveMixcutProjects(legacyOptions, ['legacy']);

  const legacyMediaDirectory = path.join(root, 'storage', 'live-mixcut', 'media', 'legacy');
  fs.mkdirSync(legacyMediaDirectory, { recursive: true });
  const legacySourceFile = path.join(legacyMediaDirectory, 'G7_旧素材.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=0x224466:s=64x64:r=25:d=1.2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', legacySourceFile]);
  const legacyHash = createHash('sha256').update(fs.readFileSync(legacySourceFile)).digest('hex');
  const legacyFingerprint = `sha256:${legacyHash}`;
  const createdAt = '2026-11-10T00:00:00.000Z';
  legacyDb.prepare(`INSERT INTO live_mixcut_productions
    (id,projectId,name,createdAt,updatedAt,status,currentVersionId,progressJson,controlState,archivedAt,planningMode)
    VALUES (?,?,?,?,?,'draft',?,?,'running',NULL,'formula')`)
    .run('batch-legacy', 'legacy', '旧批次', createdAt, createdAt, 'pv-legacy', '{"kept":true}');
  legacyDb.prepare(`INSERT INTO live_mixcut_production_versions
    (id,batchId,versionNumber,copyCount,defaultsJson,createdAt,inputState,frozenAt,planningMode)
    VALUES (?,?,1,1,'{}',?,'draft',NULL,'formula')`).run('pv-legacy', 'batch-legacy', createdAt);
  legacyDb.prepare(`INSERT INTO live_mixcut_assets
    (id,projectId,sourceKind,locationJson,contentFingerprint,mediaKind,mediaJson,status,createdAt,updatedAt)
    VALUES (?,?,'managed',?,?,?,?,'online',?,?)`)
    .run('legacy-asset', 'legacy', JSON.stringify({ kind: 'managed',
      relativePath: path.relative(root, legacySourceFile).replaceAll(path.sep, '/') }), legacyFingerprint, 'video',
    '{"durationUs":1200000,"width":64,"height":64}', createdAt, createdAt);
  legacyDb.prepare(`INSERT INTO live_mixcut_asset_sources
    (id,assetId,sourceKind,locationJson,health,createdAt,lastVerifiedIdentityJson)
    VALUES (?,?,'managed',?,'healthy',?,NULL)`)
    .run('legacy-source', 'legacy-asset', JSON.stringify({ kind: 'managed',
      relativePath: path.relative(root, legacySourceFile).replaceAll(path.sep, '/') }), createdAt);
  legacyDb.prepare(`INSERT INTO live_mixcut_formula_collections
    (id,projectId,batchId,revision,createdAt,updatedAt) VALUES (?,?,?,5,?,?)`)
    .run('legacy-collection', 'legacy', 'batch-legacy', createdAt, createdAt);
  legacyDb.prepare(`INSERT INTO live_mixcut_formula_import_sessions
    (id,collectionId,kind,fingerprint,filename,baseRevision,previewJson,state,excludedKeysJson,createdAt)
    VALUES (?,?,?,?,?,0,'{"rows":[]}','confirmed','[]',?)`)
    .run('legacy-scripts', 'legacy-collection', 'scripts', 'fp-scripts', '脚本.xlsx', createdAt);
  legacyDb.prepare(`INSERT INTO live_mixcut_formula_asset_bindings
    (id,collectionId,assetId,contentFingerprint,sourceName,sourcePath,detectedCode,logicalCode,excludedReason,createdAt,updatedAt)
    VALUES (?,?,?,?,?,?,?,?,NULL,?,?)`)
    .run('legacy-binding', 'legacy-collection', 'legacy-asset', legacyFingerprint,
      'G7_旧素材.mp4', '相机/G7_旧素材.mp4', 'G7', 'G7', createdAt, createdAt);
  // 旧七类用途（含氛围结尾）与旧归类方法。
  legacyDb.prepare(`INSERT INTO live_mixcut_formula_material_folder_sets
    (collectionId,assetId,revision,updatedAt,origin) VALUES (?,?,1,?,'ai')`)
    .run('legacy-collection', 'legacy-asset', createdAt);
  legacyDb.prepare(`INSERT INTO live_mixcut_formula_material_folders
    (collectionId,assetId,folder,revision,updatedAt) VALUES (?,?,'atmosphere_ending',1,?)`)
    .run('legacy-collection', 'legacy-asset', createdAt);
  legacyDb.prepare(`INSERT INTO live_mixcut_formula_material_folder_classifications
    (collectionId,assetId,status,source,foldersJson,rejectedJson,reason,contentFingerprint,updatedAt)
    VALUES (?,?,'assigned','vision','["atmosphere_ending"]','[]','旧七类词表',?,?)`)
    .run('legacy-collection', 'legacy-asset', legacyFingerprint, createdAt);
  // 旧人工说明、平台限制、人工区间和原声引用。
  legacyDb.prepare(`INSERT INTO live_mixcut_formula_material_profiles
    (id,collectionId,bindingId,revision,inputFingerprint,sourceJson,contentJson,origin,provenanceJson,createdAt)
    VALUES (?,?,?,2,?,?,?, 'manual',?,?)`)
    .run('legacy-profile', 'legacy-collection', 'legacy-binding', 'legacy-input-fp',
      JSON.stringify({ bindingId: 'legacy-binding', assetId: 'legacy-asset', contentFingerprint: legacyFingerprint,
        filename: 'G7_旧素材.mp4', logicalCode: 'G7' }),
      JSON.stringify({ description: '旧人工说明', category: '旧类别', sellingPoints: ['旧卖点'], actions: [], speech: 'no', evidence: [] }),
      JSON.stringify({ basis: 'manual', manualFields: ['description'] }), createdAt);
  legacyDb.prepare(`INSERT INTO live_mixcut_formula_material_detail_versions
    (id,collectionId,assetId,revision,platformsJson,voiceOver,origin,createdAt) VALUES (?,?,?,1,?,0,'manual',?)`)
    .run('legacy-detail', 'legacy-collection', 'legacy-asset', '["淘宝信息流"]', createdAt);
  legacyDb.prepare(`INSERT INTO live_mixcut_formula_asset_ranges
    (id,collectionId,assetId,contentFingerprint,revision,contentJson,createdAt) VALUES (?,?,?,?,1,?,?)`)
    .run('legacy-range', 'legacy-collection', 'legacy-asset', legacyFingerprint,
      JSON.stringify({ origin: 'manual', audioStatus: 'pending', mediaDurationUs: 1_200_000,
        ranges: [{ id: 'legacy-range-id', label: '旧人工片段', inUs: 100_000, outUs: 1_100_000, protected: null }] }), createdAt);
  const speechIdentity = captureFormulaSpeechService().identity;
  legacyDb.prepare(`INSERT INTO live_mixcut_formula_source_speech_cache
    (id,projectId,contentFingerprint,serviceIdentityJson,mediaDurationUs,status,transcriptJson,createdAt)
    VALUES (?,?,?,?,1200000,'transcribed',?,?)`)
    .run('legacy-speech', 'legacy', legacyFingerprint, JSON.stringify(speechIdentity),
      JSON.stringify({ text: '旧的原声', words: [{ text: '旧的原声', startUs: 300_000, endUs: 900_000 }],
        transcriptionIdentity: speechIdentity }), createdAt);
  legacyDb.prepare(`INSERT INTO live_mixcut_formula_material_voice_versions
    (id,collectionId,assetId,revision,status,source,reason,hasAudio,analysisId,contentFingerprint,inputFingerprint,createdAt)
    VALUES (?,?,?,1,'yes','vision','旧观察对镜',1,NULL,?,'legacy-input-fp',?)`)
    .run('legacy-voice', 'legacy-collection', 'legacy-asset', legacyFingerprint, createdAt);
  legacyDb.prepare(`INSERT INTO live_mixcut_formula_material_speech_references
    (id,collectionId,assetId,revision,available,source,referenceText,plannedLine,actualText,inUs,outUs,
     mediaDurationUs,voiceStatus,speechCacheId,serviceIdentityJson,contentFingerprint,algorithmVersion,inputFingerprint,createdAt)
    VALUES (?,?,?,1,1,'source_speech','旧的原声',NULL,'旧的原声',300000,900000,1200000,'yes',?,?,?,'formula-source-speech/1','legacy-input-fp',?)`)
    .run('legacy-reference', 'legacy-collection', 'legacy-asset', 'legacy-speech',
      JSON.stringify(speechIdentity), legacyFingerprint, createdAt);
  // 旧画面分析方法：只作说明/缓存观察，不能冒充现行有效片段。
  legacyDb.prepare(`INSERT INTO live_mixcut_formula_material_analysis
    (id,projectId,contentFingerprint,durationUs,usableInUs,usableOutUs,description,providerId,providerName,model,analysisJson,analyzedAt)
    VALUES (?,?,?,1200000,100000,1100000,'旧画面分析','fixture','旧画面模型','fixture/1',?,?)`)
    .run('legacy-analysis', 'legacy', legacyFingerprint, JSON.stringify({
      method: 'action-frames/1', summary: '旧画面分析', sellingPoints: [], semanticTags: [], qualityIssues: [],
      coverFrameTimesUs: [], usableRanges: [{ startUs: 100_000, endUs: 1_100_000, qualityScore: 0.9 }],
      scenes: [{ startUs: 0, endUs: 1_200_000, description: '旧场景', labels: [], qualityScore: 0.8 }],
    }), createdAt);
  // 旧运行记录与冻结请求。
  legacyDb.prepare(`INSERT INTO live_mixcut_formula_material_organize_runs
    (id,collectionId,providerId,providerName,model,promptVersion,inputJson,state,total,succeeded,skipped,errorsJson,message,
     startedAt,updatedAt,progressJson,providersJson)
    VALUES (?,?,?,?,?,?,?,'completed',1,1,0,'[]',NULL,?,?,'{"organize":{"total":1,"done":1,"failed":0}}','{}')`)
    .run('legacy-run', 'legacy-collection', 'fixture', '旧画面模型', 'fixture/1', 'formula-material-combined/1',
      JSON.stringify([{ bindingId: 'legacy-binding' }]), createdAt, createdAt);
  const legacyFrozenInput = {
    formatVersion: 1, algorithmVersion: 'formula-input/1', collectionId: 'legacy-collection', inputRevision: 5,
    scripts: [], sessions: [], materialIndex: { revision: 5, bindings: [], codes: [] },
    materialNotes: [{ bindingId: 'legacy-binding', frozenDescription: '冻结时的旧人工说明' }],
    assetRanges: [{ assetId: 'legacy-asset', ranges: [{ inUs: 100_000, outUs: 1_100_000 }] }],
    selectionRules: null, replacementHints: null, externalNarrations: [], mediaSources: [],
  };
  legacyDb.prepare(`INSERT INTO live_mixcut_formula_settings
    (id,collectionId,revision,scriptsSessionId,contentJson,createdAt) VALUES (?,?,1,?,?,?)`)
    .run('legacy-settings', 'legacy-collection', 'legacy-scripts',
      JSON.stringify({ selections: [{ key: '1:1', copies: 1 }], bgm: { mode: 'none', trackIds: [] } }), createdAt);
  legacyDb.prepare(`INSERT INTO live_mixcut_formula_generation_requests
    (id,projectId,batchId,collectionId,batchVersionId,settingsId,inputRevision,requestKey,seed,inputJson,createdAt,rulesVersion)
    VALUES (?,?,?,?,?,?,5,'legacy-request','legacy-seed',?,?,'formula-generation/1')`)
    .run('legacy-request', 'legacy', 'batch-legacy', 'legacy-collection', 'pv-legacy', 'legacy-settings',
      JSON.stringify(legacyFrozenInput), createdAt);

  // 收敛升级：旧库整域重建，旧身份/绑定/编号/平台/用途/说明/区间/原声/运行记录/冻结快照只留在备份里。
  const upgrade = await checkBatchProductionReadiness(legacyOptions);
  assert.equal(upgrade.available, true, `旧库升级失败：${upgrade.message ?? ''}`);
  assert.deepEqual(readLiveMixcutAppliedVersions(legacyDatabase), [1], '旧库收敛成唯一精简版本');
  assert.equal((legacyDatabase.prepare("SELECT count(*) AS n FROM live_mixcut_projects WHERE id='legacy'").get() as { n: number }).n, 0,
    '新库从空任务开始');
  const legacyBackups = fs.readdirSync(root).filter(name => name.endsWith('.bak'));
  assert.equal(legacyBackups.length, 1, '收敛必须留下唯一单文件备份');

  // 在隔离目录（测试数据根之外）从备份恢复一次，再按旧结构读回整套旧数据。
  const legacyRestoreRoot = fs.mkdtempSync(path.join(os.tmpdir(), 't05-legacy-restore-'));
  const legacyRestorePath = path.join(legacyRestoreRoot, 'workbench.db');
  fs.copyFileSync(path.join(root, legacyBackups[0]), legacyRestorePath);
  const legacyArchive = new Database(legacyRestorePath);
  legacyArchive.pragma('foreign_keys=ON');
  assert.deepEqual(legacyArchive.pragma('integrity_check'), [{ integrity_check: 'ok' }]);

  const { readFormulaGenerationRequest } = await import('../lib/live-mixcut/formula/generation.ts');
  const { formulaGenerationMaterialSnapshot } = await import('../lib/live-mixcut/formula/generation-materials.ts');

  const index = getFormulaMaterialIndex(legacyArchive, 'legacy', 'batch-legacy');
  const binding = index.bindings.find(item => item.assetId === 'legacy-asset')!;
  assert.equal(binding.logicalCode, 'G7', '备份里旧编号保留');
  assert.equal(binding.sourcePath, '相机/G7_旧素材.mp4', '备份里旧绑定来源保留');
  assert.equal(binding.available, true, '备份里旧托管来源仍可用');
  const legacyViewItem = readFormulaMaterialView(legacyArchive, 'legacy', 'batch-legacy').items.find(item => item.assetId === 'legacy-asset')!;
  assert.equal(legacyViewItem.description, '旧人工说明', '旧人工说明保留');
  assert.deepEqual(legacyViewItem.platforms, ['淘宝信息流'], '旧平台限制保留');
  assert.deepEqual(legacyViewItem.folders, ['atmosphere_ending'], '旧七类用途原样保留，不批量复制成氛围开头');
  assert.deepEqual([legacyViewItem.usableInUs, legacyViewItem.usableOutUs], [120_000, 1_080_000],
    '旧人工决策保留，预览与取用按完整输出帧向内对齐');
  assert.equal(legacyViewItem.speechReference?.text, '旧的原声', '旧原声引用保留');
  assert.equal(legacyViewItem.speechReference?.inUs, 300_000);
  const legacyNote = readFormulaMaterialNotes(legacyArchive, 'legacy', 'batch-legacy').items.find(item => item.bindingId === 'legacy-binding')!;
  assert.equal(legacyNote.analysis?.legacy, true, '旧方法分析明确标记为旧');
  assert.deepEqual([legacyNote.analysis?.usableInUs, legacyNote.analysis?.usableOutUs], [0, 0],
    '旧方法不冒充现行有效片段');
  assert.equal(legacyNote.classification?.method, 'folders/1');
  assert.equal(legacyNote.needsModel, true, '旧方法和旧词表都算缺口');
  const legacyRun = readFormulaMaterialNotes(legacyArchive, 'legacy', 'batch-legacy').run;
  assert.equal(legacyRun?.state, 'completed', '旧运行记录可读');
  assert.equal(legacyRun?.providerName, '旧画面模型');
  const legacyGap = formulaMaterialAnalysisGap(legacyArchive, 'legacy', 'batch-legacy');
  assert.equal(legacyGap.missingSources, 0, '未引用编号时不统计缺口');
  assert.equal(formulaMaterialAnalysisGap(legacyArchive, 'legacy', 'batch-legacy', ['G7']).missingSources, 0,
    'a valid manual range satisfies the gap without treating the old analysis as current');
  const frozenRequest = readFormulaGenerationRequest(legacyArchive, 'legacy', 'batch-legacy', 'legacy-request');
  assert.deepEqual(frozenRequest.input, legacyFrozenInput, '旧冻结请求逐字回读，不采用今天的新资料');
  assert.equal(formulaGenerationMaterialSnapshot(frozenRequest), null, '旧请求没有结构化快照时继续走兼容读法');
  assert.equal(fs.existsSync(legacySourceFile), true);
  assert.equal(createHash('sha256').update(fs.readFileSync(legacySourceFile)).digest('hex'), legacyHash,
    '升级不能改写旧原片');

  legacyArchive.close();
  legacyDb.close();
  legacyDb = null;
  console.log('material-flow-acceptance: v17 旧库收敛后可在备份里读回身份/绑定/编号/平台/用途/说明/区间/原声/运行记录/冻结快照');
} finally {
  if (legacyDb) { try { legacyDb.close(); } catch { /* 已关闭 */ } }
  globalThis.fetch = originalFetch;
  closeDb();
  if (previousRoot === undefined) delete process.env.CREATIVE_STUDIO_DATA_ROOT;
  else process.env.CREATIVE_STUDIO_DATA_ROOT = previousRoot;
  if (previousDesktop === undefined) delete process.env.CREATIVE_STUDIO_DESKTOP;
  else process.env.CREATIVE_STUDIO_DESKTOP = previousDesktop;
  if (previousSecret === undefined) delete process.env.CREATIVE_STUDIO_DESKTOP_SECRET;
  else process.env.CREATIVE_STUDIO_DESKTOP_SECRET = previousSecret;
  if (previousAsrUrl === undefined) delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
  else process.env.FINAL_EDIT_ALIGNMENT_BASE_URL = previousAsrUrl;
  if (previousAsrKey === undefined) delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;
  else process.env.FINAL_EDIT_ALIGNMENT_API_KEY = previousAsrKey;
  if (previousAsrModel === undefined) delete process.env.FINAL_EDIT_ALIGNMENT_MODEL;
  else process.env.FINAL_EDIT_ALIGNMENT_MODEL = previousAsrModel;
  fs.rmSync(mediaRoot, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
}
