import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';
import { fixtureStages, type StagePlan } from './luna-workflow-stage-fixture.ts';

register('./typescript-extension-loader.mjs', import.meta.url);

/**
 * 票 04：用途位置偏好与运动边界的组合验收。
 *
 * 一条链路：素材分析 → 统一素材资料 → 配镜（实际编号公式）→ 排时间（实际取段）。
 * 真实临时 SQLite、真实 FFmpeg 媒体；视觉/归类/复核全部用可控替身，不调用真实收费模型。
 *
 * 真实样本边界来自 docs/verification/material-usage-placement-and-boundary-quality/real-model-results.json：
 * - M12 真实模型仍返回整段 0–9.603s（用户接受为已知限制）；组合流程改用可控 partial +
 *   用户确认的人工区间 1.0–9.2s，验证排时间不越界，不把自动整段当作质量通过。
 * - M16 人工 1.0–6.0s。M16、M8、M52、M1、M56 的旧复核范围作为阶段替身的输入，验证新规则内缩与对齐。
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'placement-boundary-acceptance-'));
const mediaRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'placement-boundary-media-'));
const previousRoot = process.env.CREATIVE_STUDIO_DATA_ROOT;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
const originalFetch = globalThis.fetch;

const US = 1_000_000;
const STEP_US = 250_000;
const db = new Database(path.join(root, 'workbench.db'));
db.pragma('foreign_keys=ON');

const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
const { seedLiveMixcutProjects } = await import('./live-mixcut-test-helpers.ts');
const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
const { runFfmpeg } = await import('../lib/ffmpeg.ts');
const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
const { registerFormulaAssetBinding, refreshFormulaMaterialIndex } = await import('../lib/live-mixcut/formula/material-bindings.ts');
const { readFormulaMaterialNotes, organizeFormulaMaterialNotes } =
  await import('../lib/live-mixcut/formula/material-notes.ts');
const { readFormulaMaterialFolderItem } = await import('../lib/live-mixcut/formula/material-folder-query.ts');
const { saveFormulaMaterialFolders } = await import('../lib/live-mixcut/formula/material-folder-store.ts');
const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
const { saveFormulaMaterialDetails } = await import('../lib/live-mixcut/formula/material-details.ts');
const { readFormulaAssetRanges, saveFormulaAssetRanges } = await import('../lib/live-mixcut/formula/asset-ranges.ts');
const { readViralMaterialCatalog } = await import('../lib/live-mixcut/viral/material-catalog.ts');
const { planViralBatch } = await import('../lib/live-mixcut/viral/planner.ts');
const { createFormulaImportSession, confirmFormulaImportSession } = await import('../lib/live-mixcut/formula/import-store.ts');
const { saveFormulaSettings, readFormulaSettings } = await import('../lib/live-mixcut/formula/settings-store.ts');
const { defaultFormulaProductionSettings } = await import('../lib/live-mixcut/formula/production-settings.ts');
const { createFormulaGenerationRequest, readFormulaGenerationRequest } = await import('../lib/live-mixcut/formula/generation.ts');
const { formulaGenerationMaterialSnapshot } = await import('../lib/live-mixcut/formula/generation-materials.ts');
const { beginFormulaInputRevision } = await import('../lib/live-mixcut/formula/input-revision.ts');
const { readFormulaInputEditing } = await import('../lib/live-mixcut/formula/input-editing.ts');
const { buildFormulaSchedulingMaterials } = await import('../lib/live-mixcut/formula/pipeline-v2.ts');
const { assignFormulaVoice } = await import('../lib/live-mixcut/scheduling/voice.ts');
const { arrangeFormulaTime } = await import('../lib/live-mixcut/scheduling/arrange-time.ts');
const { validateFormulaShortFilm } = await import('../lib/live-mixcut/scheduling/validate.ts');
const {
  readVideoEffectiveBoundary, videoEffectiveUsableRanges,
  VIDEO_BOUNDARY_ANALYSIS_METHOD, VIDEO_BOUNDARY_REVIEW_METHOD,
} = await import('../lib/media-core/adapters/video-analysis.ts');
const { FORMULA_MATERIAL_FOLDER_METHOD } = await import('../lib/live-mixcut/formula/material-folders.ts');

interface AssetFixture {
  assetId: string; bindingId: string; logicalCode: string; contentFingerprint: string;
}
interface AnalysisSpec {
  durationUs: number; summary: string; folders: string[];
  boundary: unknown;
  frameCoverage?: unknown;
  action?: {
    description: string; seen: boolean; kind: 'discrete' | 'continuous';
    startUs: number; doneUs: number | null; endUs: number; prepUs: [number, number] | null;
    reason: string; stepUs: number;
  };
}

const counters = { analyze: 0, classify: 0, review: 0, speech: 0, unexpectedFetch: 0, realPaid: 0 };
globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
  counters.unexpectedFetch += 1;
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  throw new Error(`组合验收不允许外部请求：${url}`);
}) as typeof fetch;

const specs = new Map<string, AnalysisSpec>();
const stagePlans = new Map<string, StagePlan>();
const stageCalls = { prepare: 0, coarse: 0, head: 0, tail: 0 };
const stages = fixtureStages(db, stageCalls, stagePlans);

function framesFor(durationUs: number) {
  return Array.from({ length: Math.floor(durationUs / STEP_US) + 1 },
    (_, index) => ({ index: index + 1, timeUs: index * STEP_US }));
}

function coverageFor(frames: Array<{ timeUs: number }>, durationUs: number) {
  return {
    frameCount: frames.length,
    firstFrameUs: frames[0]?.timeUs ?? 0,
    lastFrameUs: frames[frames.length - 1]?.timeUs ?? 0,
    frameTimesUs: frames.map(frame => frame.timeUs),
    firstDecodableUs: frames[0]?.timeUs ?? 0,
    lastDecodableUs: frames[frames.length - 1]?.timeUs ?? 0,
    coversFirst: true, coversLast: true,
    stepUs: STEP_US, maxGapUs: STEP_US, problems: [],
    durationUs,
  };
}

/** 真实评估记录的复核边界；不是本轮模型调用结果。 */
function reviewedBoundary(input: {
  status: 'reviewed_entire' | 'reviewed_partial'; startUs: number; endUs: number;
  startReason: string; endReason: string; startEvidence?: string[]; endEvidence?: string[];
}) {
  const kind = input.status === 'reviewed_entire' ? 'entire' : 'partial';
  const evidence = {
    startReason: input.startReason, endReason: input.endReason,
    startEvidence: input.startEvidence ?? [input.startReason],
    endEvidence: input.endEvidence ?? [input.endReason],
    usedAudioEvidence: false, reviewed: true,
  };
  return {
    status: input.status, startUs: input.startUs, endUs: input.endUs,
    evidence,
    raw: { kind, startFrame: 1, endFrame: 2, startEvidence: evidence.startEvidence,
      endEvidence: evidence.endEvidence, startReason: evidence.startReason,
      endReason: evidence.endReason, reason: evidence.startReason },
    corrections: [],
    review: {
      method: VIDEO_BOUNDARY_REVIEW_METHOD, status: 'reviewed', kind, reason: '真实评估记录复核',
      evidence: { startReason: evidence.startReason, endReason: evidence.endReason,
        startEvidence: evidence.startEvidence, endEvidence: evidence.endEvidence },
      audio: { used: false, cueCount: 0 },
      before: { status: input.status, startUs: input.startUs, endUs: input.endUs },
      after: { status: input.status, startUs: input.startUs, endUs: input.endUs },
      request: { images: 24, headWindowUs: [0, 0], tailWindowUs: [0, 0], frameTimesUs: [] },
    },
  };
}

/** M12 类可控分析：开头晃动后稳定、尾部反向回拉的 partial；由抽帧时间真实换算。 */
function controlledM12() {
  const durationUs = 9_603_333;
  const frames = framesFor(durationUs);
  const coverage = coverageFor(frames, durationUs);
  const initial = readVideoEffectiveBoundary({
    kind: 'partial', startFrame: 4, endFrame: 38,
    startEvidence: ['0.75 秒后构图才稳定'], endEvidence: ['9.375 秒处画面开始反向回拉'],
    startReason: '开头有轻微起手晃动，0.75 秒后才稳定', endReason: '尾部收手反向回拉',
  }, frames, durationUs, STEP_US, coverage);
  assert.equal(initial.status, 'partial', '可控 M12 初判必须是 partial');
  assert.equal(initial.startUs, 750_000);
  assert.equal(initial.endUs, 9_375_000);
  const boundary = {
    ...initial,
    status: 'reviewed_partial',
    evidence: { ...initial.evidence, reviewed: true },
    review: {
      method: VIDEO_BOUNDARY_REVIEW_METHOD, status: 'reviewed', kind: 'partial',
      reason: '开头晃动后稳定，尾部回拉开始前结束',
      evidence: { startReason: initial.evidence.startReason, endReason: initial.evidence.endReason,
        startEvidence: initial.evidence.startEvidence, endEvidence: initial.evidence.endEvidence },
      audio: { used: false, cueCount: 0 },
      before: { status: initial.status, startUs: initial.startUs, endUs: initial.endUs },
      after: { status: 'reviewed_partial', startUs: initial.startUs, endUs: initial.endUs },
      request: { images: 24, headWindowUs: [0, 2_400_000], tailWindowUs: [7_203_333, 9_603_333],
        frameTimesUs: [], coverage },
    },
  };
  return { durationUs, frames, coverage, boundary };
}

function buildAnalysis(spec: AnalysisSpec) {
  const frames = framesFor(spec.durationUs);
  const coverage = spec.frameCoverage ?? coverageFor(frames, spec.durationUs);
  return {
    method: VIDEO_BOUNDARY_ANALYSIS_METHOD,
    durationUs: spec.durationUs,
    frameStepUs: STEP_US,
    frameCoverage: coverage,
    summary: spec.summary,
    sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [],
    usableRanges: videoEffectiveUsableRanges(spec.boundary as never),
    scenes: [{ startUs: 0, endUs: spec.durationUs, description: spec.summary, labels: [], qualityScore: 1 }],
    boundary: spec.boundary,
    ...(spec.action ? { action: spec.action } : {}),
    folders: spec.folders,
    foldersMethod: FORMULA_MATERIAL_FOLDER_METHOD,
    speechObservation: { onCamera: 'no' as const, reason: '画面里没有对镜说话' },
  };
}

const model = {
  id: 'fixture-placement-boundary-vision',
  name: '组合验收可控画面模型',
  model: 'fixture/placement-boundary-1',
  async analyze(input: { assetId: string }) {
    counters.analyze += 1;
    const spec = specs.get(input.assetId);
    if (!spec) throw new Error(`没有为素材 ${input.assetId} 准备可控分析`);
    return buildAnalysis(spec);
  },
  async classify() {
    counters.classify += 1;
    throw new Error('本验收为每条分析直接返回用途，不应再单独归类');
  },
  async reviewBoundary() {
    counters.review += 1;
    throw new Error('本验收的边界都已复核完成，不应再调用复核');
  },
};

async function videoFile(name: string, color: string, seconds: number): Promise<string> {
  const file = path.join(mediaRoot, name);
  await runFfmpeg(['-f', 'lavfi', '-i', `color=${color}:s=96x160:r=25:d=${seconds}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
  return file;
}

function resetCounters(): void {
  counters.analyze = 0;
  counters.classify = 0;
  counters.review = 0;
  counters.speech = 0;
  counters.unexpectedFetch = 0;
}

function noteOf(bindingIdValue: string) {
  return readFormulaMaterialNotes(db, 'p', batchId).items.find(item => item.bindingId === bindingIdValue)!;
}

function viewItem(assetId: string) {
  return readFormulaMaterialView(db, 'p', batchId).items.find(item => item.assetId === assetId)!;
}

async function explicitAnalyze(bindingIds?: string[]) {
  return await organizeFormulaMaterialNotes(db, 'p', batchId,
    { expectedRevision: readFormulaMaterialNotes(db, 'p', batchId).revision,
      ...(bindingIds ? { bindingIds } : {}), lunaBoundary: { stages } }, model as never);
}

async function patchFolders(assetId: string, folders: string[]) {
  const current = readFormulaMaterialFolderItem(db, 'p', batchId, assetId);
  return saveFormulaMaterialFolders(db, 'p', batchId,
    { assetId, folders: folders as never, expectedRevision: current.foldersRevision });
}

async function importExternalFormula(codes: string, platform = '小红书') {
  const notes = readFormulaMaterialNotes(db, 'p', batchId);
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('脚本').addRows([
    ['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案'],
    [1, platform, codes.split(' ').length, 8, codes, '组合验收脚本。\n第二行。\n第三行。'],
  ]);
  const imported = await createFormulaImportSession(db, 'p', batchId, {
    kind: 'scripts', filename: '组合验收脚本.xlsx', bytes: Buffer.from(await workbook.xlsx.writeBuffer()),
    expectedRevision: notes.revision,
  });
  confirmFormulaImportSession(db, 'p', batchId, imported.id, {
    expectedRevision: readFormulaMaterialNotes(db, 'p', batchId).revision, excludedKeys: [],
  });
  return imported;
}

function planInput(materials: unknown[], scripts: unknown[], rankings: unknown[], options?: unknown) {
  return planViralBatch({ materials, scripts, rankings, sellingPoints: [], ...(options ? { options } : {}) } as never);
}

function scriptDraft(id: string, platform: string, lines: string[], copies = 1) {
  return {
    id, platform, copies, templateName: `模板-${id}`,
    lines: lines.map((text, index) => ({
      index, text, paragraph: index === 0 ? 'hook' : index === lines.length - 1 ? 'cta' : 'selling_point',
      sellingPointIds: [], isVoiceOver: false, voIndex: null,
    })),
  };
}

function ranking(scriptId: string, lines: Array<[number, Array<[string, number]>]>) {
  return {
    scriptId,
    lines: lines.map(([lineIndex, candidates]) => ({
      lineIndex, candidates: candidates.map(([code, score]) => ({ code, score })),
    })),
  };
}

interface PlannedFilmLike {
  id: string;
  slots: ReadonlyArray<{ code: string; candidates: ReadonlyArray<{ code: string }>;
    material: { wide?: boolean } }>;
}

function codesOf(film: { slots: ReadonlyArray<{ code: string }> }): string[] {
  return film.slots.map(slot => slot.code);
}

function filmOf(result: { films: readonly PlannedFilmLike[] }, id: string): PlannedFilmLike {
  const film = result.films.find(item => item.id === id);
  assert.ok(film, `应生成成片 ${id}`);
  return film;
}

function selectionFor(codes: string[], assets: Record<string, string | null>) {
  return { slots: codes.map((code, index) => ({ slotId: `slot-${index}`, logicalCode: code, assetId: assets[code] ?? null })) } as never;
}

function takes(lineIndex: number, text: string, seconds: number) {
  return { lineIndex, text, durationUs: Math.round(seconds * US), words: [] };
}

function clipsOf(timeline: { clips: Array<{ logicalCode: string; assetId: string; sourceInUs: number; sourceOutUs: number;
  timelineStartFrame: number; timelineEndFrame: number; kind: string; fillerCause?: string }> },
code: string) {
  return timeline.clips.filter(clip => clip.logicalCode === code);
}

function fileMap(materials: Array<{ files: Array<{ assetId: string; usableInUs: number; usableOutUs: number;
  durationUs: number; action?: { startUs: number; doneUs: number | null; endUs: number; seen: boolean } | null }> }>) {
  return new Map(materials.flatMap(material => material.files).map(file => [file.assetId, file]));
}

function assertTimelineWithin(timeline: {
  clips: Array<{ logicalCode: string; assetId: string; sourceInUs: number; sourceOutUs: number;
    timelineStartFrame: number; timelineEndFrame: number; kind: string }>;
}, materials: Array<{ files: Array<{ assetId: string; usableInUs: number; usableOutUs: number; durationUs: number;
  action?: { startUs: number; doneUs: number | null; endUs: number; seen: boolean } | null }> }>, label: string) {
  const files = fileMap(materials);
  for (const clip of timeline.clips) {
    const file = files.get(clip.assetId);
    if (!file) throw new Error(`${label} 的镜头 ${clip.logicalCode} 找不到有效文件`);
    assert.ok(clip.timelineEndFrame > clip.timelineStartFrame, `${label} 的 ${clip.logicalCode} 不能是静帧`);
    assert.ok(clip.sourceOutUs > clip.sourceInUs, `${label} 的 ${clip.logicalCode} 原片区间必须为正`);
    assert.ok(clip.sourceInUs >= file.usableInUs - 40_000,
      `${label} 的 ${clip.logicalCode} 起点 ${clip.sourceInUs} 早于有效片段 ${file.usableInUs}`);
    assert.ok(clip.sourceOutUs <= file.usableOutUs + 40_000,
      `${label} 的 ${clip.logicalCode} 终点 ${clip.sourceOutUs} 越过有效片段 ${file.usableOutUs}`);
    assert.ok(clip.sourceOutUs <= file.durationUs + 40_000, `${label} 的 ${clip.logicalCode} 越过原片长度`);
    assert.equal(clip.timelineEndFrame - clip.timelineStartFrame,
      Math.round((clip.sourceOutUs - clip.sourceInUs) / 40_000),
      `${label} 的 ${clip.logicalCode} 时间线长度必须等于原片取段，不能变速`);
    if (clip.kind === 'filler') {
      assert.ok(clip.timelineEndFrame - clip.timelineStartFrame >= 25,
        `${label} 的补镜 ${clip.logicalCode} 至少要 1 秒真实画面`);
    }
  }
}

let batchId = '';
const assets: Record<string, AssetFixture> = {};

try {
  // -------------------------------------------------------------------------
  // 0. 真实临时库、批次和六条真实样本边界的媒体夹具。
  // -------------------------------------------------------------------------
  db.exec(`CREATE TABLE projects (id TEXT PRIMARY KEY,name TEXT NOT NULL);
    INSERT INTO projects (id,name) VALUES ('p','组合验收');
    CREATE TABLE final_edit_tts_providers (id TEXT PRIMARY KEY,name TEXT,type TEXT,baseUrl TEXT,apiKey TEXT,keyEnv TEXT,model TEXT,enabled INTEGER);`);
  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  batchId = createBatchProduction(db, 'p', '用途位置与运动边界组合验收', undefined, { planningMode: 'formula' });

  // 真实评估记录（用户授权的第 5 轮）是这轮组合验收的输入边界，不是本轮调用结果。
  const realResults = JSON.parse(fs.readFileSync(
    path.join(process.cwd(), 'docs', 'verification', 'material-usage-placement-and-boundary-quality', 'real-model-results.json'),
    'utf8')) as {
    calls: { analyze: number; review: number; failed: number };
    samples: Array<{ code: string; review: { review: { after: { status: string; startUs: number; endUs: number } } } }>;
  };
  const realAfter = (code: string) => {
    const sample = realResults.samples.find(item => item.code === code);
    assert.ok(sample, `真实评估记录缺少 ${code}`);
    return sample!.review.review.after;
  };
  const m16Real = realAfter('M16');
  const m8Real = realAfter('M8');
  const m52Real = realAfter('M52');
  const m1Real = realAfter('M1');
  const m56Real = realAfter('M56');
  const m12Real = realAfter('M12');
  assert.deepEqual([m16Real.status, m16Real.startUs, m16Real.endUs], ['reviewed_partial', 0, 6_625_000]);
  assert.deepEqual([m8Real.status, m8Real.startUs, m8Real.endUs], ['reviewed_partial', 3_000_000, 8_936_667]);
  assert.deepEqual([m52Real.status, m52Real.startUs, m52Real.endUs], ['reviewed_partial', 0, 7_981_180]);
  assert.deepEqual([m1Real.status, m1Real.startUs, m1Real.endUs], ['reviewed_entire', 0, 6_803_333]);
  assert.deepEqual([m56Real.status, m56Real.startUs, m56Real.endUs], ['reviewed_entire', 0, 5_885_000]);
  // M12 自动整段是用户已接受的已知限制；组合流程另用可控 partial + 人工区间，不拿它冒充质量通过。
  assert.deepEqual([m12Real.status, m12Real.startUs, m12Real.endUs], ['reviewed_entire', 0, 9_603_333]);

  const colors = ['0x405060', '0x506040', '0x604050', '0x405060', '0x605040', '0x405060'];
  const files = [
    await videoFile('M12_产品展示_氛围_全平台_无人出镜.mp4', colors[0]!, 10.3),
    await videoFile('M16_产品展示_氛围_全平台_无人出镜.mp4', colors[1]!, 7.5),
    await videoFile('M8_产品展示_氛围_全平台_无人出镜.mp4', colors[2]!, 9.6),
    await videoFile('M52_产品展示_整体外观_小红书_无人出镜.mp4', colors[3]!, 9.5),
    await videoFile('M1_产品展示_细节_全平台_无人出镜.mp4', colors[4]!, 7.4),
    await videoFile('M56_产品展示_氛围_小红书_无人出镜.mp4', colors[5]!, 6.5),
  ];
  const names = [
    'M12_产品展示_氛围_全平台_无人出镜.mp4',
    'M16_产品展示_氛围_全平台_无人出镜.mp4',
    'M8_产品展示_氛围_全平台_无人出镜.mp4',
    'M52_产品展示_整体外观_小红书_无人出镜.mp4',
    'M1_产品展示_细节_全平台_无人出镜.mp4',
    'M56_产品展示_氛围_小红书_无人出镜.mp4',
  ];
  const codes = ['M12', 'M16', 'M8', 'M52', 'M1', 'M56'];
  for (const [index, code] of codes.entries()) {
    const assetId = await registerManagedCopy(db, 'p', { sourcePath: files[index]!, displayName: names[index]! });
    const binding = registerFormulaAssetBinding(db, 'p', batchId, { assetId, sourcePath: `素材/${names[index]!}` });
    assert.equal(binding.logicalCode, code);
    assets[code] = { assetId, bindingId: binding.id, logicalCode: code, contentFingerprint: binding.contentFingerprint };
  }

  const m12Controlled = controlledM12();
  specs.set(assets.M12!.assetId, {
    durationUs: m12Controlled.durationUs, summary: '开头晃动后稳定，尾部反向回拉的客厅展示',
    folders: ['atmosphere_ending'], boundary: m12Controlled.boundary, frameCoverage: m12Controlled.coverage,
    action: { description: '横向展示产品', seen: true, kind: 'continuous',
      startUs: 1_200_000, doneUs: 8_400_000, endUs: 9_000_000, prepUs: null, reason: '产品展示完成', stepUs: STEP_US },
  });
  specs.set(assets.M16!.assetId, {
    durationUs: 6_903_000, summary: '结尾反向回移前结束的产品展示',
    folders: ['atmosphere_ending'], boundary: reviewedBoundary({
      status: 'reviewed_partial', startUs: m16Real.startUs, endUs: m16Real.endUs,
      startReason: '开头即正式展示', endReason: '6.625 秒处反向回移，正式运镜退出',
    }),
    action: { description: '展示产品', seen: true, kind: 'discrete',
      startUs: 0, doneUs: 5_000_000, endUs: 6_500_000, prepUs: null, reason: '展示完成', stepUs: STEP_US },
  });
  specs.set(assets.M8!.assetId, {
    durationUs: 8_937_000, summary: '开头门框遮挡后才进入正式画面',
    folders: ['hook_opening'], boundary: reviewedBoundary({
      status: 'reviewed_partial', startUs: m8Real.startUs, endUs: m8Real.endUs,
      startReason: '开头有门框遮挡', endReason: '正式展示持续到片尾',
    }),
  });
  specs.set(assets.M52!.assetId, {
    durationUs: 8_820_000, summary: '手部离画处收紧的整体外观',
    folders: [], boundary: reviewedBoundary({
      status: 'reviewed_partial', startUs: m52Real.startUs, endUs: m52Real.endUs,
      startReason: '开头即正式展示', endReason: '7.981 秒手部离画，正式内容退出',
    }),
  });
  specs.set(assets.M1!.assetId, {
    durationUs: 6_803_333, summary: '整段正式稳定的产品细节',
    folders: [], boundary: reviewedBoundary({
      status: 'reviewed_entire', startUs: m1Real.startUs, endUs: m1Real.endUs,
      startReason: '首尾均为正式内容', endReason: '整段正式稳定',
    }),
    action: { description: '擦拭产品', seen: true, kind: 'discrete',
      startUs: 0, doneUs: 6_600_000, endUs: 6_800_000, prepUs: null, reason: '擦完', stepUs: STEP_US },
  });
  specs.set(assets.M56!.assetId, {
    durationUs: 5_885_000, summary: '整段正式稳定的氛围结尾',
    folders: ['promo_ending'], boundary: reviewedBoundary({
      status: 'reviewed_entire', startUs: m56Real.startUs, endUs: m56Real.endUs,
      startReason: '首尾均为正式内容', endReason: '整段正式稳定',
    }),
  });

  // -------------------------------------------------------------------------
  // 1. 显式分析：边界与用途进入统一素材资料。
  // -------------------------------------------------------------------------
  resetCounters();
  const bindings = codes.map(code => assets[code]!.bindingId);
  // Replay the historical review as controlled observations through the current Luna decision.
  // The evidence keeps its exact endpoints; V2 consumes the current frame-aligned range.
  for (const [index, code] of codes.entries()) {
    const boundary = specs.get(assets[code]!.assetId)!.boundary as { startUs: number; endUs: number };
    stagePlans.set(names[index]!, { coarse: { startUs: boundary.startUs, endUs: boundary.endUs },
      head: { endpointUs: boundary.startUs }, tail: { endpointUs: boundary.endUs } });
  }
  const firstRun = await explicitAnalyze(bindings);
  assert.equal(firstRun.run?.state, 'completed', `显式分析失败：${firstRun.run?.message ?? ''}`);
  assert.deepEqual(counters, { analyze: 6, classify: 0, review: 0, speech: 0, unexpectedFetch: 0, realPaid: 0 },
    '六条素材各一次可控画面分析；边界已复核、用途随分析返回，不再单独归类/复核/原声');
  assert.deepEqual([stageCalls.coarse, stageCalls.head, stageCalls.tail], [6, 6, 6]);
  for (const [index, code] of codes.entries()) {
    const facts = viewItem(assets[code]!.assetId).analysis?.boundary?.automaticFacts;
    assert.equal(facts?.status, 'complete');
    assert.deepEqual(facts?.reviewedRangeUs, stagePlans.get(names[index]!)!.coarse);
  }
  assert.deepEqual([viewItem(assets.M12!.assetId).usableInUs, viewItem(assets.M12!.assetId).usableOutUs],
    [760_000, 8_360_000], 'M12 保留正时间入点，出点向内一秒，再对齐完整帧');
  assert.deepEqual([viewItem(assets.M16!.assetId).usableInUs, viewItem(assets.M16!.assetId).usableOutUs], [1_000_000, 5_600_000]);
  assert.deepEqual([viewItem(assets.M8!.assetId).usableInUs, viewItem(assets.M8!.assetId).usableOutUs], [3_000_000, 7_920_000]);
  assert.deepEqual([viewItem(assets.M52!.assetId).usableInUs, viewItem(assets.M52!.assetId).usableOutUs], [1_000_000, 6_960_000]);
  assert.deepEqual([viewItem(assets.M1!.assetId).usableInUs, viewItem(assets.M1!.assetId).usableOutUs], [1_000_000, 5_800_000]);
  assert.deepEqual([viewItem(assets.M56!.assetId).usableInUs, viewItem(assets.M56!.assetId).usableOutUs], [1_000_000, 4_880_000]);
  assert.deepEqual(viewItem(assets.M52!.assetId).folders, []);
  assert.equal(viewItem(assets.M52!.assetId).wide, true, '仅全景事实仍从素材来源保留');
  assert.equal(viewItem(assets.M52!.assetId).wideExperience, false);

  // -------------------------------------------------------------------------
  // 2. 人工用途、人工说明、人工有效片段优先；重分析不覆盖。
  // -------------------------------------------------------------------------
  await patchFolders(assets.M12!.assetId, ['atmosphere_opening', 'atmosphere_ending']);
  await patchFolders(assets.M8!.assetId, ['atmosphere_opening']);
  const m12Note = noteOf(assets.M12!.bindingId);
  const m8Note = noteOf(assets.M8!.bindingId);
  await saveFormulaMaterialDetails(db, 'p', batchId, {
    assetId: assets.M12!.assetId,
    profile: { bindingId: assets.M12!.bindingId, expectedProfileId: m12Note.profile?.id ?? null,
      description: '人工确认：1.0 秒稳定，9.2 秒开始回拉' },
  });
  await saveFormulaMaterialDetails(db, 'p', batchId, {
    assetId: assets.M8!.assetId,
    profile: { bindingId: assets.M8!.bindingId, expectedProfileId: m8Note.profile?.id ?? null,
      description: '人工确认：开头门框遮挡后可用' },
  });
  let ranges = readFormulaAssetRanges(db, 'p', batchId);
  const m12RangeItem = ranges.items.find(item => item.assetId === assets.M12!.assetId)!;
  await saveFormulaAssetRanges(db, 'p', batchId, {
    assetId: assets.M12!.assetId, contentFingerprint: m12RangeItem.contentFingerprint,
    expectedInputRevision: ranges.inputRevision, expectedRangeRevision: m12RangeItem.saved?.revision ?? 0,
    confirmed: true, ranges: [{ inUs: 1_000_000, outUs: 9_200_000, label: '用户确认 M12 人工区间' }],
  } as never);
  assert.deepEqual([viewItem(assets.M12!.assetId).usableInUs, viewItem(assets.M12!.assetId).usableOutUs],
    [1_000_000, 9_200_000], '人工有效片段优先于可控边界');
  // 用户 2026-11-15 目视：M16 1.0–6.0 秒可用，最后一秒回拉；人工区间优先于模型 0–6.625 秒。
  ranges = readFormulaAssetRanges(db, 'p', batchId);
  const m16RangeItem = ranges.items.find(item => item.assetId === assets.M16!.assetId)!;
  await saveFormulaAssetRanges(db, 'p', batchId, {
    assetId: assets.M16!.assetId, contentFingerprint: m16RangeItem.contentFingerprint,
    expectedInputRevision: ranges.inputRevision, expectedRangeRevision: m16RangeItem.saved?.revision ?? 0,
    confirmed: true, ranges: [{ inUs: 1_000_000, outUs: 6_000_000, label: '用户确认 M16 人工区间' }],
  } as never);
  assert.deepEqual([viewItem(assets.M16!.assetId).usableInUs, viewItem(assets.M16!.assetId).usableOutUs],
    [1_000_000, 6_000_000], 'M16 人工区间 1.0–6.0 优先');
  assert.equal(viewItem(assets.M12!.assetId).foldersOrigin, 'manual');
  assert.equal(viewItem(assets.M8!.assetId).foldersOrigin, 'manual');

  // 删除 M12 画面分析制造缺口，再用相反用途/说明的重分析补齐；人工字段必须保持。
  const m12Fingerprint = m12Note.source.contentFingerprint;
  db.prepare('DELETE FROM live_mixcut_formula_material_analysis WHERE projectId=? AND contentFingerprint=?')
    .run('p', m12Fingerprint);
  specs.set(assets.M12!.assetId, { ...specs.get(assets.M12!.assetId)!,
    summary: 'AI 想改写的人工说明', folders: ['hook_opening'] });
  resetCounters();
  const reanalysis = await explicitAnalyze([assets.M12!.bindingId]);
  assert.equal(reanalysis.run?.state, 'completed');
  assert.equal(counters.analyze, 1, '重分析只补 M12 这一条边界缺口');
  const protectedM12 = viewItem(assets.M12!.assetId);
  assert.deepEqual(protectedM12.folders, ['atmosphere_opening', 'atmosphere_ending'], '重分析不覆盖人工用途');
  assert.equal(protectedM12.description, '人工确认：1.0 秒稳定，9.2 秒开始回拉', '重分析不覆盖人工说明');
  assert.deepEqual([protectedM12.usableInUs, protectedM12.usableOutUs], [1_000_000, 9_200_000],
    '重分析不覆盖人工有效片段');
  assert.equal(protectedM12.range?.ranges[0]?.inUs, 1_000_000);
  assert.equal(protectedM12.range?.ranges[0]?.outUs, 9_200_000);
  assert.deepEqual(viewItem(assets.M8!.assetId).folders, ['atmosphere_opening']);

  // -------------------------------------------------------------------------
  // 3. 真实统一资料进入配镜：实际编号公式体现位置偏好。
  // -------------------------------------------------------------------------
  const catalog = readViralMaterialCatalog(db, 'p', batchId);
  assert.equal(catalog.items.length, 6, '同一素材身份只形成一条候选');
  const catalogM12 = catalog.items.find(item => item.logicalCode === 'M12')!;
  assert.deepEqual(catalogM12.folders, ['atmosphere_opening', 'atmosphere_ending']);
  assert.deepEqual([catalogM12.usableInUs, catalogM12.usableOutUs], [1_000_000, 9_200_000]);
  assert.equal(catalog.items.find(item => item.logicalCode === 'M52')!.wide, true);
  assert.deepEqual(catalog.items.find(item => item.logicalCode === 'M1')!.folders, [], '无用途素材仍在候选里');

  const scripts = [
    scriptDraft('A', '抖音', ['看这个开场。', '看这个中间。', '点下方看看。']),
    scriptDraft('B', '抖音', ['再看这个开场。', '最后一句。']),
    scriptDraft('C', '抖音', ['看这个开场三。', '最后一句三。']),
    scriptDraft('D', '小红书', ['看这个开场五。', '最后一句五。']),
  ];
  const rankings = [
    ranking('A', [
      [0, [['M1', 9.8], ['M8', 9.6], ['M12', 9.0]]],
      [1, [['M12', 9.5], ['M52', 9.2], ['M1', 9.0]]],
      [2, [['M52', 10], ['M56', 9.8], ['M16', 9.7], ['M1', 9.0]]],
    ]),
    ranking('B', [[0, [['M8', 10], ['M12', 9.5], ['M1', 9.0]]], [1, [['M12', 10], ['M1', 9.0]]]]),
    ranking('C', [[0, [['M8', 10], ['M1', 9.0]]], [1, [['M16', 10], ['M1', 9.0]]]]),
    ranking('D', [[0, [['M56', 10], ['M52', 9.0]]], [1, [['M52', 10], ['M1', 9.0]]]]),
  ];
  const main = planInput(catalog.items, scripts, rankings);
  assert.deepEqual(main.skipped, [], '位置偏好不能导致少出');
  assert.deepEqual(codesOf(filmOf(main, 'A-1')), ['M8', 'M12', 'M16'],
    '首镜选开头用途 M8；最后一行在平台可用的结尾候选中选 M16');
  assert.deepEqual(codesOf(filmOf(main, 'B-1')), ['M12', 'M1'],
    '首镜改用双用途 M12；同一成片最后一行不重复用 M12，仍由 M1 兜底');
  assert.deepEqual(codesOf(filmOf(main, 'C-1')), ['M1', 'M16'],
    'M8 已当过开场时不重复；无用途 M1 仍可参与，最后一行选结尾用途 M16');
  assert.deepEqual(codesOf(filmOf(main, 'D-1')), ['M56', 'M52'],
    '仅全景 M52 在最后一行仍是结尾适配事实');
  const openings = main.films.map(film => film.slots[0]!.code);
  assert.equal(new Set(openings).size, openings.length, '开场镜头全批不重复');
  const aLast = filmOf(main, 'A-1').slots[2]!;
  assert.equal(aLast.code, 'M16');
  assert.deepEqual(aLast.candidates.map(candidate => candidate.code), ['M16', 'M1'],
    '平台不符的 M52/M56 不能进入抖音候选，也不能被用途偏好放行');
  const dLast = filmOf(main, 'D-1').slots[1]!;
  assert.equal(dLast.material.wide, true, '最后一行选中的是仅全景素材');
  for (const film of main.films) {
    for (const slot of film.slots) {
      assert.equal(new Set(slot.candidates.map(candidate => candidate.code)).size, slot.candidates.length,
        '同一素材多用途只形成一条候选，不重复计权');
    }
  }
  assert.deepEqual(main.report.shotUsage.find(item => item.code === 'M12'),
    { code: 'M12', uses: 2 }, '双用途按实际出现次数计，一次使用不因两个用途加权');
  assert.equal(main.report.capViolations, 0, '查重硬条件保持');
  assert.equal(main.report.sameScriptViolations, 0);

  // 双用途在结尾位置：单独一条成片看最后一行选择。
  const dualEnding = planInput(catalog.items,
    [scriptDraft('E', '抖音', ['看这个开场。', '最后一句。'])],
    [ranking('E', [[0, [['M1', 10]]], [1, [['M12', 10], ['M16', 9]]]])]);
  assert.deepEqual(codesOf(filmOf(dualEnding, 'E-1')), ['M1', 'M12'], '双用途 M12 也能当最后一行结尾镜头');

  // 查重上限 0：结尾用途不能越过已用镜头；M16 被别的成片用过后改选普通 M1。
  const strict = planInput(catalog.items,
    [scriptDraft('X', '抖音', ['看这个开场。', '最后一句。']),
      scriptDraft('Y', '抖音', ['再看这个开场。', '最后一句二。'])],
    [ranking('X', [[0, [['M8', 10], ['M1', 9]]], [1, [['M16', 10], ['M1', 9]]]]),
      ranking('Y', [[0, [['M8', 10], ['M12', 9]]], [1, [['M16', 10], ['M1', 9]]]])],
    { cap: 0 });
  assert.deepEqual(codesOf(filmOf(strict, 'X-1')), ['M8', 'M16']);
  assert.deepEqual(codesOf(filmOf(strict, 'Y-1')), ['M12', 'M1'],
    'M16 已被别的成片用掉时，结尾偏好服从查重，不硬配');
  assert.equal(strict.report.capViolations, 0);

  // 同一成片里不因双用途重复同一个镜头。
  const sameFilm = planInput(catalog.items,
    [scriptDraft('Z', '抖音', ['看这个开场。', '最后一句。'])],
    [ranking('Z', [[0, [['M12', 10], ['M1', 9]]], [1, [['M12', 10], ['M1', 9]]]])]);
  assert.deepEqual(codesOf(filmOf(sameFilm, 'Z-1')), ['M12', 'M1'], '同一条成片里 M12 不重复使用');

  // 人工清空用途前后：先按结尾用途选 M56，清空后新配镜不再偏向它。
  const clearBefore = planInput(catalog.items,
    [scriptDraft('Q', '小红书', ['最后一句。'])],
    [ranking('Q', [[0, [['M1', 10], ['M56', 9]]]])]);
  assert.deepEqual(codesOf(filmOf(clearBefore, 'Q-1')), ['M56'], '人工清空前，M56 的结尾用途优先于更高分的无用途 M1');

  // -------------------------------------------------------------------------
  // 4. 冻结外来脚本与生成快照：顺序不变，后续人工修改不改写旧请求。
  // -------------------------------------------------------------------------
  const imported = await importExternalFormula('M56 M52 M16');
  const settingsView = readFormulaSettings(db, 'p', batchId);
  assert.equal(settingsView.scripts.length, 1);
  assert.deepEqual(settingsView.scripts[0]!.codes, ['M56', 'M52', 'M16'], '外来编号公式顺序按表保留');
  const production = defaultFormulaProductionSettings();
  production.audio = { mode: 'mixed', tts: null };
  production.packaging = { mode: 'none', templateIds: [] };
  const settings = await saveFormulaSettings(db, 'p', batchId, {
    expectedInputRevision: settingsView.inputRevision,
    expectedSettingsRevision: settingsView.saved?.revision ?? 0,
    scriptsSessionId: imported.id,
    settings: { selections: [{ key: settingsView.scripts[0]!.key, copies: 1 }],
      bgm: { mode: 'none', trackIds: [] }, production },
  });
  assert.ok(settings.saved);
  const request = await createFormulaGenerationRequest(db, 'p', batchId, {
    requestKey: 'placement-boundary-combination', settingsId: settings.saved!.id,
    expectedInputRevision: readFormulaMaterialView(db, 'p', batchId).revision,
    rulesVersion: 'formula-generation/2',
    // 新规矩按稿逐句配镜：这里注入假模型，把三行依次配到导入公式里的三个编号，
    // 冻结结构断言仍专注在有效片段、用途与边界上。
    matchModel: { id: 'fixture', name: '测试文本模型', model: 'fixture-line-match',
      async complete(input: { userPrompt: string }) {
        const body = JSON.parse(input.userPrompt) as { script: { lines: Array<{ lineIndex: number }> } };
        const codes = ['M56', 'M52', 'M16'];
        return { lines: body.script.lines.map(line => ({ lineIndex: line.lineIndex,
          candidates: codes[line.lineIndex] ? [{ code: codes[line.lineIndex], score: 9 }] : [] })) };
      } },
  });
  assert.deepEqual(request.outputs[0]!.slots.map(slot => slot.logicalCode), ['M56', 'M52', 'M16'],
    '冻结请求的编号公式顺序不变');
  assert.deepEqual(request.input.scripts[0]!.codes, ['M56', 'M52', 'M16']);
  const frozenRequestJson = JSON.stringify(request.input);
  const frozenSnapshot = formulaGenerationMaterialSnapshot(request);
  assert.ok(frozenSnapshot);
  const frozenM12 = frozenSnapshot!.view.items.find(item => item.assetId === assets.M12!.assetId)!;
  assert.deepEqual([frozenM12.usableInUs, frozenM12.usableOutUs], [1_000_000, 9_200_000], '生成快照冻结 M12 人工区间');
  assert.deepEqual(frozenM12.folders, ['atmosphere_opening', 'atmosphere_ending']);
  assert.deepEqual(frozenSnapshot!.view.items.find(item => item.assetId === assets.M56!.assetId)!.folders,
    ['promo_ending'], '生成快照冻结 M56 当时的用途');
  assert.equal(frozenSnapshot!.view.items.find(item => item.assetId === assets.M52!.assetId)!.wide, true);

  // -------------------------------------------------------------------------
  // 5. 排时间：公式、替代、补镜、结尾镜头都只取各自有效片段。
  // -------------------------------------------------------------------------
  const m12 = assets.M12!.assetId;
  const m16 = assets.M16!.assetId;
  const m8 = assets.M8!.assetId;
  const m52 = assets.M52!.assetId;
  const m1 = assets.M1!.assetId;
  const m56 = assets.M56!.assetId;
  const assetsByCode: Record<string, string | null> = {
    M8: m8, M12: m12, M16: m16, M52: m52, M1: m1, M56: m56, S99: null,
  };

  // 5a. 组合成片：M8 公式 + 长配音补镜、M12 动作余量、M16 多用原片、S99 替代、结尾补镜。
  const s1Codes = ['M8', 'M12', 'M16', 'M1', 'S99'];
  const s1Materials = buildFormulaSchedulingMaterials(db, 'p', request,
    selectionFor(s1Codes, assetsByCode), new Map());
  const s1Lines = ['看这个开场。', '看这个中间。', '看这个结尾。', '看这个细节。', '最后一句。'];
  const s1Plan = assignFormulaVoice({
    script: { scriptNumber: '90', copyIndex: 1, lines: s1Lines, codes: s1Codes },
    materials: s1Materials, judgment: null, voiceMode: 'narration',
  });
  const s1Timeline = arrangeFormulaTime({
    plan: s1Plan, materials: s1Materials, judgment: null, scriptNumber: '90', copyIndex: 1,
    narrations: [takes(0, s1Lines[0]!, 6.0), takes(1, s1Lines[1]!, 1.4), takes(2, s1Lines[2]!, 5.0),
      takes(3, s1Lines[3]!, 1.0), takes(4, s1Lines[4]!, 1.0)],
  });
  assert.deepEqual(validateFormulaShortFilm({ plan: s1Plan, timeline: s1Timeline, materials: s1Materials }), []);
  assertTimelineWithin(s1Timeline, s1Materials, '组合成片');
  assert.ok(s1Timeline.clips.some(clip => clip.kind === 'filler' && clip.fillerCause === 'overflow'),
    '长配音必须用补镜补足，不能静帧');
  const s1Substitute = s1Timeline.clips.find(clip => clip.kind === 'substitute');
  assert.ok(s1Substitute, '缺号 S99 必须有替代镜头');
  assert.equal(s1Substitute!.logicalCode, 'S99');
  assert.ok([m52, m56].includes(s1Substitute!.assetId), '替代镜头来自可用素材，不静帧');
  assert.ok(['wide', 'other'].includes(
    (s1Substitute as unknown as { substitution?: { from?: string } }).substitution?.from ?? ''),
  '替代镜头来源记录正确');
  // 六条真实样本都在组合成片里承担过实际取段：M1 公式、M52/M56 补镜或替代。
  for (const assetId of [m8, m12, m16, m1, m52, m56]) {
    assert.ok(s1Timeline.clips.some(clip => clip.assetId === assetId), `组合成片必须实际用到 ${assetId}`);
  }

  const s1M8 = clipsOf(s1Timeline, 'M8')[0]!;
  assert.ok(s1M8.sourceInUs >= 3_000_000 && s1M8.sourceOutUs <= 8_936_667 + 40_000, 'M8 只取 3.0s 后的正式画面');
  const s1M12 = clipsOf(s1Timeline, 'M12')[0]!;
  assert.ok(s1M12.sourceInUs >= 1_000_000 && s1M12.sourceOutUs <= 9_200_000,
    `M12 排时间必须在人工 1.0–9.2s 内，实际 ${s1M12.sourceInUs}–${s1M12.sourceOutUs}`);
  assert.ok(s1M12.sourceOutUs >= 8_880_000 && s1M12.sourceOutUs <= 8_940_000,
    'M12 动作做完 +0.5 秒余量后仍落在有效片段内');
  const s1M16 = clipsOf(s1Timeline, 'M16')[0]!;
  assert.ok(s1M16.sourceInUs >= 1_000_000 && s1M16.sourceOutUs <= 6_000_000,
    'M16 按人工 1.0–6.0 秒取段，不进入开头和最后一秒回拉');
  assert.ok(s1M16.sourceOutUs >= 5_900_000, 'M16 用满人工区间覆盖整句配音');
  assert.equal(s1M16.timelineEndFrame - s1M16.timelineStartFrame, 125,
    'M16 用 5 秒人工区间覆盖配音，不额外插补镜');
  const s1M16Index = s1Timeline.clips.findIndex(clip => clip === s1M16);
  assert.equal(s1Timeline.clips[s1M16Index + 1]!.assetId, m1, 'M16 后面直接接公式镜头，没有因多用原片插补镜');
  const s1M1 = clipsOf(s1Timeline, 'M1')[0]!;
  assert.ok(s1M1.sourceInUs >= 0 && s1M1.sourceOutUs <= 6_803_333 + 40_000, 'M1 动作余量不能越过 6.803 秒有效片段');

  // 5b. 外来公式的实际取段顺序与冻结一致；结尾补镜使用双用途 M12。
  const s2Codes = ['M56', 'M52', 'M16'];
  const s2Materials = buildFormulaSchedulingMaterials(db, 'p', request,
    selectionFor(s2Codes, assetsByCode), new Map());
  const s2Lines = ['看这个开场。', '看这个中间。', '最后一句。'];
  const s2Plan = assignFormulaVoice({
    script: { scriptNumber: '91', copyIndex: 1, lines: s2Lines, codes: s2Codes },
    materials: s2Materials, judgment: null, voiceMode: 'narration',
  });
  const s2Timeline = arrangeFormulaTime({
    plan: s2Plan, materials: s2Materials, judgment: null, scriptNumber: '91', copyIndex: 1,
    narrations: [takes(0, s2Lines[0]!, 1.0), takes(1, s2Lines[1]!, 1.0), takes(2, s2Lines[2]!, 5.0)],
  });
  assert.deepEqual(validateFormulaShortFilm({ plan: s2Plan, timeline: s2Timeline, materials: s2Materials }), []);
  assertTimelineWithin(s2Timeline, s2Materials, '外来公式成片');
  assert.deepEqual(s2Timeline.clips.filter(clip => clip.kind === 'shot').map(clip => clip.logicalCode),
    ['M56', 'M52', 'M16'], '排时间按冻结的外来公式顺序取段');
  const s2M16 = clipsOf(s2Timeline, 'M16')[0]!;
  assert.ok(s2M16.sourceInUs >= 1_000_000 && s2M16.sourceOutUs <= 6_000_000,
    'M16 片尾收尾和多用原片都不能越过人工 1.0–6.0 秒');
  assert.ok(s2M16.sourceOutUs >= 5_900_000, 'M16 用满人工区间覆盖最后一句配音');
  const s2Ending = s2Timeline.clips.filter(clip => clip.kind === 'filler' && clip.fillerCause === 'ending');
  assert.ok(s2Ending.length > 0);
  assert.equal(s2Ending.at(-1)!.assetId, m12, '结尾补镜选择双用途 M12');
  assert.ok(s2Ending.at(-1)!.sourceInUs >= 1_000_000 && s2Ending.at(-1)!.sourceOutUs <= 9_200_000,
    'M12 结尾镜头也在人工 1.0–9.2s 内');
  const s2Json = JSON.stringify(s2Timeline);

  // -------------------------------------------------------------------------
  // 6. 冻结后改用途/有效片段：旧请求与旧取段不变，新资料才生效；没有隐式模型调用。
  // -------------------------------------------------------------------------
  const editing = readFormulaInputEditing(db, 'p', batchId);
  assert.equal(editing.canRevise, true, '冻结后要修改资料，必须显式建立新的输入版本');
  beginFormulaInputRevision(db, 'p', batchId, {
    expectedBatchVersionId: editing.batchVersionId!,
    expectedInputRevision: readFormulaMaterialView(db, 'p', batchId).revision,
  });
  await patchFolders(assets.M56!.assetId, []);
  ranges = readFormulaAssetRanges(db, 'p', batchId);
  const m8RangeItem = ranges.items.find(item => item.assetId === assets.M8!.assetId)!;
  await saveFormulaAssetRanges(db, 'p', batchId, {
    assetId: assets.M8!.assetId, contentFingerprint: m8RangeItem.contentFingerprint,
    expectedInputRevision: ranges.inputRevision, expectedRangeRevision: m8RangeItem.saved?.revision ?? 0,
    confirmed: true, ranges: [{ inUs: 3_500_000, outUs: 8_000_000, label: '冻结后新增的人工区间' }],
  } as never);
  assert.equal(JSON.stringify(readFormulaGenerationRequest(db, 'p', batchId, request.id).input), frozenRequestJson,
    '冻结脚本、生成快照和旧请求不被后续人工修改改写');
  assert.deepEqual(formulaGenerationMaterialSnapshot(readFormulaGenerationRequest(db, 'p', batchId, request.id))!
    .view.items.find(item => item.assetId === m56)!.folders, ['promo_ending'],
  '旧快照仍读冻结时的 M56 用途');
  assert.deepEqual([viewItem(assets.M56!.assetId).folders, viewItem(assets.M56!.assetId).foldersOrigin], [[], 'manual'],
    '人工清空进入新资料');
  assert.deepEqual([viewItem(assets.M8!.assetId).usableInUs, viewItem(assets.M8!.assetId).usableOutUs],
    [3_520_000, 8_000_000], '冻结后的新人工区间按完整帧回读，只影响新资料');
  assert.equal(viewItem(assets.M8!.assetId).foldersOrigin, 'manual', 'M8 的人工用途仍在，冻结后的区间修改不动用途');

  const s2MaterialsAgain = buildFormulaSchedulingMaterials(db, 'p', request,
    selectionFor(s2Codes, assetsByCode), new Map());
  const s2PlanAgain = assignFormulaVoice({
    script: { scriptNumber: '91', copyIndex: 1, lines: s2Lines, codes: s2Codes },
    materials: s2MaterialsAgain, judgment: null, voiceMode: 'narration',
  });
  const s2Rebuilt = arrangeFormulaTime({
    plan: s2PlanAgain, materials: s2MaterialsAgain, judgment: null, scriptNumber: '91', copyIndex: 1,
    narrations: [takes(0, s2Lines[0]!, 1.0), takes(1, s2Lines[1]!, 1.0), takes(2, s2Lines[2]!, 5.0)],
  });
  assert.equal(JSON.stringify(s2Rebuilt), s2Json, '同一冻结请求重排得到逐字相同的旧成片时间轴');

  const catalogAfterClear = readViralMaterialCatalog(db, 'p', batchId);
  assert.deepEqual(catalogAfterClear.items.find(item => item.logicalCode === 'M56')!.folders, []);
  const clearAfter = planInput(catalogAfterClear.items,
    [scriptDraft('Q', '小红书', ['最后一句。'])],
    [ranking('Q', [[0, [['M1', 10], ['M56', 9]]]])]);
  assert.deepEqual(codesOf(filmOf(clearAfter, 'Q-1')), ['M1'], '人工清空后，新配镜不再把 M56 当结尾偏好');

  resetCounters();
  await checkBatchProductionReadiness({ db, ...schemaUpgradeRuntimePaths(root) });
  await refreshFormulaMaterialIndex(db, 'p', batchId);
  readFormulaMaterialView(db, 'p', batchId);
  readViralMaterialCatalog(db, 'p', batchId);
  await patchFolders(assets.M1!.assetId, []);
  const callsBeforeRepeat = { ...stageCalls };
  await explicitAnalyze();
  assert.deepEqual(stageCalls, callsBeforeRepeat, '已有边界事实无需再调用 Luna');
  assert.deepEqual(counters, { analyze: 0, classify: 0, review: 0, speech: 0, unexpectedFetch: 0, realPaid: 0 },
    '升级、刷新、浏览、改用途、没有缺口的显式分析都不能隐式调用模型');

  const calls = {
    analyze: 7, classify: 0, review: 0, speech: 0, lunaStages: stageCalls,
    paidVision: 0, paidText: 0, paidAsr: 0, paidTts: 0, export: 0,
    afterFreeze: { analyze: 0, classify: 0, review: 0, speech: 0 },
  };
  console.log(`placement-boundary-acceptance: 主批公式 ${main.films.map(film => `${film.id}=${film.formula}`).join('；')}`);
  console.log(`placement-boundary-acceptance: S1 取段 ${s1Timeline.clips.map(clip =>
    `${clip.kind}:${clip.logicalCode}@${(clip.sourceInUs / US).toFixed(2)}-${(clip.sourceOutUs / US).toFixed(2)}`).join('，')}`);
  console.log(`placement-boundary-acceptance: S2 取段 ${s2Timeline.clips.map(clip =>
    `${clip.kind}:${clip.logicalCode}@${(clip.sourceInUs / US).toFixed(2)}-${(clip.sourceOutUs / US).toFixed(2)}`).join('，')}`);
  console.log(`placement-boundary-acceptance: M12 人工 1.00–9.20s；M16 真实边界 0–6.625s；调用 ${JSON.stringify(calls)}`);
  console.log('placement-boundary-acceptance: 用途位置偏好进入实际编号公式与排时间、M12 人工区间不越界、真实样本边界、冻结兼容与零隐式调用通过');
} finally {
  globalThis.fetch = originalFetch;
  try { db.close(); } catch { /* 已关闭 */ }
  if (previousRoot === undefined) delete process.env.CREATIVE_STUDIO_DATA_ROOT;
  else process.env.CREATIVE_STUDIO_DATA_ROOT = previousRoot;
  fs.rmSync(mediaRoot, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
}
