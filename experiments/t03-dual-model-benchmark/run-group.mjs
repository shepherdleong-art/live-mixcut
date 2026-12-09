/**
 * 跑一组：一次显式「分析素材」，并把运输层观测、按样本计时、落库结果全部记下来。
 *
 * 这个文件在**子进程**里跑（每组一个进程），所以 SQLite 句柄、内存里的自适应并发额度、
 * 参数降级记忆都从干净状态开始；四组之间不共享任何进程内状态。
 *
 * 用法：node --import ./experiments/offline-benchmark/lib/alias-hook.mjs \
 *        experiments/t03-dual-model-benchmark/run-group.mjs <groupId> [--samples G01,G02] [--suffix retry1]
 */

import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { applyEnv } from './lib/env.mjs';
import { OUTPUT_DIR, RAW_DIR, groupById, rawGroupPath } from './lib/paths.mjs';
import { createAttributionModel, createTransportLog } from './lib/instrument.mjs';

applyEnv();
const groupId = process.argv[2];
if (!groupId) throw new Error('缺少 groupId');
const group = groupById(groupId);

/** 只跑部分样本（重试失败项用）；--suffix 让结果单独落盘，便于计分时合并并统计重试。 */
const samplesArg = process.argv.findIndex(arg => arg === '--samples');
const onlySamples = samplesArg >= 0 ? String(process.argv[samplesArg + 1] ?? '').split(',').filter(Boolean) : null;
const suffixArg = process.argv.findIndex(arg => arg === '--suffix');
const suffix = suffixArg >= 0 ? String(process.argv[suffixArg + 1] ?? '') : '';
const outputPath = suffix ? rawGroupPath(group.id).replace(/\.json$/u, `${suffix}.json`) : rawGroupPath(group.id);

const groupsFile = JSON.parse(fs.readFileSync(path.join(OUTPUT_DIR, 'groups.json'), 'utf8'));
const context = groupsFile.groups[groupId];
if (!context) throw new Error(`groups.json 里没有 ${groupId}`);

process.env.LIVE_MIXCUT_DATA_ROOT = groupsFile.dataRoot;
process.env.CREATIVE_STUDIO_DATA_ROOT = groupsFile.dataRoot;
process.env.CREATIVE_STUDIO_LITELLM_PORT = '4011';

const log = message => { process.stdout.write(`[run:${groupId}] ${message}\n`); };

// 起跑前断言：本组项目里不能有任何画面分析行（否则等于复用别人的缓存）。
if (!onlySamples) {
  const guard = new Database(groupsFile.dbPath, { readonly: true });
  const before = guard.prepare('SELECT count(*) c FROM live_mixcut_formula_material_analysis WHERE projectId=?').get(context.projectId);
  guard.close();
  if (before.c !== 0) throw new Error(`${groupId} 起跑前已有 ${before.c} 行分析缓存，拒绝运行`);
}

const { getDb } = await import('../../lib/db.ts');
const { readFormulaMaterialNotes, organizeFormulaMaterialNotes } = await import('../../lib/live-mixcut/formula/material-notes.ts');
const { resolveVideoContentModel } = await import('../../lib/media-core/adapters/video-analysis.ts');
const { resolveLunaBoundaryStages } = await import('../../lib/media-core/luna-boundary/service.ts');
const { loadFormulaLunaStageCache } = await import('../../lib/live-mixcut/formula/material-luna-boundary-store.ts');

const db = getDb();
const notes = readFormulaMaterialNotes(db, context.projectId, context.batchId);
const selected = context.bindings.filter(item => !onlySamples || onlySamples.includes(item.sampleId));
const bindingIds = notes.items
  .filter(item => item.available && !item.excluded)
  .filter(item => selected.some(binding => binding.bindingId === item.bindingId))
  .map(item => item.bindingId);
log(`可分析素材 ${bindingIds.length} 条，revision=${notes.revision}${onlySamples ? `（只跑 ${onlySamples.join(',')}）` : ''}`);

const model = await resolveVideoContentModel(group.providerId);
const stages = await resolveLunaBoundaryStages(group.providerId, {
  loadStage: async identity => loadFormulaLunaStageCache(db, context.projectId, identity),
});
log(`实际模型 ${model.model}（providerId=${model.id}）`);

const sampleByCode = new Map(context.bindings.map(item => [String(item.logicalCode), item.sampleId]));
const sampleByFileName = new Map();
for (const item of notes.items) {
  const binding = context.bindings.find(entry => entry.bindingId === item.bindingId);
  if (binding) sampleByFileName.set(item.sourceName, binding.sampleId);
}
const attribution = createAttributionModel(model, { logicalCodeToSample: sampleByCode, fileNameToSample: sampleByFileName });

const transport = createTransportLog();
const startedAt = Date.now();
const startedIso = new Date().toISOString();
let error = null;
try {
  await organizeFormulaMaterialNotes(db, context.projectId, context.batchId, {
    expectedRevision: notes.revision,
    bindingIds,
    dynamicGrid: group.dynamicGrid,
    lunaBoundary: { stages },
  }, attribution.model);
} catch (caught) {
  error = caught instanceof Error ? `${caught.name}: ${caught.message}` : String(caught);
  log(`整组失败：${error}`);
} finally {
  transport.restore();
}
const batchWaitMs = Date.now() - startedAt;

// 落库结果：每组都从**本组项目**读回来，避免拿到别的组。
const runRow = db.prepare(`SELECT * FROM live_mixcut_formula_material_organize_runs
  WHERE collectionId=(SELECT id FROM live_mixcut_formula_collections WHERE projectId=? AND batchId=?)
  ORDER BY startedAt DESC LIMIT 1`).get(context.projectId, context.batchId);
const after = readFormulaMaterialNotes(db, context.projectId, context.batchId);
const itemByBinding = new Map(after.items.map(item => [item.bindingId, item]));

const samples = selected.map(binding => {
  const item = itemByBinding.get(binding.bindingId) ?? null;
  const analysis = item?.analysis ?? null;
  const timing = attribution.timings.get(binding.sampleId) ?? null;
  const requests = transport.bySample(binding.sampleId);
  const modelRequests = requests.filter(entry => entry.kind === 'model');
  const first = modelRequests[0] ?? null;
  const localPrepMs = timing?.analyzeStart && first ? first.startedAt - timing.analyzeStart : null;
  const firstRoundMs = first?.ms ?? null;
  const followUpMs = modelRequests.slice(1).reduce((sum, entry) => sum + (entry.ms ?? 0), 0);
  return {
    sampleId: binding.sampleId,
    bindingId: binding.bindingId,
    logicalCode: binding.logicalCode,
    contentFingerprint: binding.contentFingerprint,
    timing: {
      analyzeStart: timing?.analyzeStart ?? null,
      analyzeEnd: timing?.analyzeEnd ?? null,
      localPrepMs,
      firstRoundMs,
      followUpMs,
      totalMs: timing?.analyzeStart && timing?.analyzeEnd ? timing.analyzeEnd - timing.analyzeStart : null,
      classifyCalls: timing?.classifyCalls ?? 0,
    },
    requests: modelRequests.map(entry => ({ stage: entry.stage, kind: entry.kind, httpStatus: entry.httpStatus,
      ms: entry.ms, responseModel: entry.responseModel, finishReason: entry.finishReason,
      errorCode: entry.errorCode, error: entry.error })),
    requestCount: modelRequests.length,
    failures: modelRequests.filter(entry => entry.httpStatus !== 200).map(entry => ({ httpStatus: entry.httpStatus, error: entry.error })),
    observation: analysis ? {
      usableInUs: analysis.usableInUs,
      usableOutUs: analysis.usableOutUs,
      description: analysis.description,
      sellingPoints: analysis.sellingPoints ?? [],
      boundary: analysis.boundary,
      boundaryVersion: analysis.boundaryVersion,
      boundaryIssues: analysis.boundaryIssues,
      frameCoverage: analysis.frameCoverage,
      legacy: analysis.legacy,
    } : null,
    automaticBoundary: item?.automaticBoundary ?? null,
    folders: item?.folders ?? [],
    foldersOrigin: item?.foldersOrigin ?? null,
    voiceType: item?.voiceType ?? null,
    voiceTypeSource: item?.voiceTypeSource ?? null,
    plannedLine: item?.plannedLine ?? null,
    speech: item?.speech ?? null,
    needsVideoObservationAfter: item?.needsVideoObservation ?? null,
    stale: item?.stale ?? null,
  };
});

fs.mkdirSync(RAW_DIR, { recursive: true });
const payload = {
  schema: 't03-group-run/1',
  group: { ...group, projectId: context.projectId, batchId: context.batchId },
  retry: Boolean(onlySamples),
  startedAt: startedIso,
  finishedAt: new Date().toISOString(),
  batchWaitMs,
  error,
  resolvedModel: { id: model.id, name: model.name, model: model.model },
  run: runRow ? {
    id: runRow.id, state: runRow.state, providerId: runRow.providerId, providerName: runRow.providerName,
    model: runRow.model, promptVersion: runRow.promptVersion, input: JSON.parse(runRow.inputJson ?? '{}'),
    providers: JSON.parse(runRow.providersJson ?? '{}'), progress: JSON.parse(runRow.progressJson ?? '{}'),
    errors: JSON.parse(runRow.errorsJson ?? '[]'), total: runRow.total, succeeded: runRow.succeeded, skipped: runRow.skipped,
    startedAt: runRow.startedAt, updatedAt: runRow.updatedAt,
  } : null,
  notes: { revision: after.revision, runState: after.run?.state ?? null },
  callCount: {
    model: transport.modelRequests().length,
    cos: transport.countsByKind().cos ?? 0,
    asr: transport.countsByKind().asr ?? 0,
    other: (transport.countsByKind().other ?? 0) + (transport.countsByKind().litellm_other ?? 0),
  },
  responseModels: [...new Set(transport.modelRequests().map(entry => entry.responseModel).filter(Boolean))],
  samples,
  allRequests: transport.requests.map(entry => ({ ...entry, startedAt: entry.startedAt - startedAt })),
};
fs.writeFileSync(outputPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
log(`完成：batchWait=${batchWaitMs}ms 模型请求=${payload.callCount.model} 响应模型=${payload.responseModels.join('|')} 失败样本=${samples.filter(sample => sample.failures.length).length}`);
log(`结果 → ${outputPath}`);
console.log(JSON.stringify({ ok: !error, groupId, batchWaitMs, callCount: payload.callCount, error,
  samples: samples.length, failed: samples.filter(sample => sample.failures.length).map(sample => sample.sampleId) }));
