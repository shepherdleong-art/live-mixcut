#!/usr/bin/env node
/**
 * 工单 01 编排入口：manifest → 抽音频 → 在线 ASR → 离线 ASR → 本机边界 → 现行 AI 边界（可选）
 * → 评分 → SRT → 中文报告。
 *
 * 纪律：
 * - 原片目录只读；生产数据根只读（AI 基线用隔离副本）。
 * - 任何一项跑不通只记缺测，不中断整批，也不伪造数字。
 * - 没有 `frozen.json` 时必须显式 `--provisional` 才出报告，且报告首行印草案警告。
 *
 * 用法：
 *   node experiments/offline-benchmark/run-benchmark.mjs --provisional
 *   node experiments/offline-benchmark/run-benchmark.mjs --provisional --force-online --only V01
 *   node experiments/offline-benchmark/run-benchmark.mjs --provisional --skip-ai
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  ANNOTATION_DIR, BADCASE_DIR, EXPERIMENT_DIR, OUTPUT_DIR, RAW_AI_BOUNDARY_DIR,
  RAW_LOCAL_BOUNDARY_DIR, RAW_ONLINE_DIR, SRT_DIR, DEFAULT_OFFLINE_PYTHON,
} from './lib/paths.mjs';
import { assertWritable } from './lib/guard.mjs';
import { SAMPLES, samplePath, DOMAIN_TERMS } from './lib/samples.mjs';
import { buildManifest, writeManifest } from './manifest.mjs';
import { loadVolcEnv, transcribeOnline, ensureAsrWav } from './lib/online-asr.mjs';
import { discoverEngineNames, runOfflineAsr } from './lib/offline-asr.mjs';
import { analyzeLocalBoundary } from './local-boundary/index.mjs';
import { detectFilmingCommands, scoreCommands, aggregateCommandScores } from './lib/commands.mjs';
import { aggregateBoundary, compareBoundary, errorStats, formatSeconds, formatTimecode } from './lib/boundary.mjs';
import { characterErrorRate } from './lib/cer.mjs';
import { digitMismatches, domainTermMismatches, tokenize } from './lib/normalize.mjs';
import { evaluateAll, VERDICT } from './lib/thresholds.mjs';
import { ANNOTATION_VERSION, SAMPLE_IDS, validateAnnotations } from './lib/annotation-schema.mjs';
import {
  loadTemplate, renderBoundaryTable, renderChecklistTable, renderConclusionBlock,
  renderDistributionTable, renderMissingTable, renderProvisionalBanner, renderTemplate, renderThresholdTable,
  table, formatRatio, formatMs, formatMiB,
} from './lib/report.mjs';
import { srtForSample } from './lib/srt.mjs';

// ── 参数 ────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const flag = name => argv.includes(`--${name}`);
const option = (name, fallback = null) => {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 && argv[index + 1] && !argv[index + 1].startsWith('--') ? argv[index + 1] : fallback;
};

const provisional = flag('provisional');
const force = flag('force');
const forceOnline = force || flag('force-online');
const forceOffline = force || flag('force-offline');
const forceLocal = force || flag('force-local');
const forceAi = force || flag('force-ai');
const skipOnline = flag('skip-online');
const skipOffline = flag('skip-offline');
const skipLocal = flag('skip-local');
const skipAi = flag('skip-ai');
const offlinePython = option('offline-python', DEFAULT_OFFLINE_PYTHON);
const aiTimeboxMs = Number(option('ai-timebox-ms', 240_000));
const only = (option('only', null) ?? '').split(',').map(item => item.trim()).filter(Boolean);
const targets = only.length ? SAMPLES.filter(sample => only.includes(sample.id)) : SAMPLES;

const runLog = [];
const missing = [];
const draftPath = path.join(ANNOTATION_DIR, 'draft.json');
const frozenPath = path.join(ANNOTATION_DIR, 'frozen.json');
function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  runLog.push(line);
  console.log(line);
}
function recordMissing(scope, target, reason, command) {
  missing.push({ scope, target, reason, command: command ?? null });
  log(`缺测 · ${scope} · ${target}：${reason}`);
}
function writeJson(target, payload) {
  const safe = assertWritable(target);
  fs.mkdirSync(path.dirname(safe), { recursive: true });
  fs.writeFileSync(safe, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return safe;
}
function readJson(target) {
  try {
    return JSON.parse(fs.readFileSync(target, 'utf8'));
  } catch {
    return null;
  }
}
function ensureDir(target) {
  fs.mkdirSync(assertWritable(target), { recursive: true });
  return target;
}

// ── 1. 清单 ────────────────────────────────────────────────────────────
const stageStarted = Date.now();
log('阶段 1/8 · 生成样本清单（ffprobe 实测）');
const manifest = buildManifest();
writeManifest(manifest);
const probeById = new Map(manifest.samples.map(sample => [sample.id, sample]));
for (const id of manifest.totals.missing) recordMissing('样本', id, '原片不存在（只读目录里找不到该文件名）', 'node experiments/offline-benchmark/manifest.mjs');
log(`清单就绪：${manifest.totals.presentCount}/${manifest.totals.sampleCount} 条存在；表列 ${manifest.totals.listedTotalSec}s，实测 ${manifest.totals.measuredTotalSec}s，差 ${manifest.totals.deltaSec}s（${(Date.now() - stageStarted) / 1000}s）`);

// ── 2. 在线 ASR ────────────────────────────────────────────────────────
log('阶段 2/8 · 现行在线语音识别');
ensureDir(RAW_ONLINE_DIR);
const volc = loadVolcEnv();
if (!volc.keyPresent) {
  recordMissing('在线 ASR', '全部 24 条', `未配置 CREATIVE_STUDIO_VOLC_ASR_API_KEY（${volc.filePresent ? '已找到 .env.local 但没有该项' : '.env.local 不存在'}）`, 'node experiments/offline-benchmark/run-benchmark.mjs --provisional');
}
/** @type {Record<string, any>} */
const online = {};
for (const sample of targets) {
  const file = samplePath(sample);
  const target = path.join(RAW_ONLINE_DIR, `${sample.id}.json`);
  const cached = forceOnline ? null : readJson(target);
  if (cached) {
    online[sample.id] = cached;
    log(`  在线 ${sample.id} 复用缓存（${cached.status}）`);
    continue;
  }
  if (skipOnline || !volc.keyPresent) {
    online[sample.id] = { sampleId: sample.id, status: 'unconfigured', reason: '本次运行跳过或未配置' };
    continue;
  }
  const result = await transcribeOnline({ sampleId: sample.id, file, env: volc.env });
  online[sample.id] = result;
  writeJson(target, { ...result, words: result.words ?? [], text: result.text ?? '' });
  log(`  在线 ${sample.id} ${result.status}（${result.wallMs}ms，${result.words?.length ?? 0} 词）`);
}
// 缺测登记放在缓存判定之后：复用缓存时也要照样把缺测原因写进报告，不能让「跑过就消失」。
if (volc.keyPresent) {
  for (const sample of targets) {
    const result = online[sample.id];
    if (result?.status && result.status !== 'transcribed') {
      recordMissing('在线 ASR', sample.id, result.reason ?? result.status, `node experiments/offline-benchmark/run-benchmark.mjs --provisional --force-online --only ${sample.id}`);
    }
  }
}

// ── 3. 离线 ASR ────────────────────────────────────────────────────────
log('阶段 3/8 · 离线语音识别（契约调用）');
const engineNames = discoverEngineNames();
log(`  引擎目录映射：${JSON.stringify(engineNames)}`);
const OFFLINE_ENGINES = Object.keys(engineNames);
/** @type {Record<string, Record<string, any>>} */
const offline = Object.fromEntries(OFFLINE_ENGINES.map(engine => [engine, {}]));
for (const sample of targets) {
  if (skipOffline) break;
  let wavPath;
  try {
    const wav = ensureAsrWav(sample.id, samplePath(sample));
    wavPath = wav.wavPath;
  } catch (error) {
    for (const engine of OFFLINE_ENGINES) {
      offline[engine][sample.id] = { ok: false, status: 'wav_failed', reason: error instanceof Error ? error.message : String(error) };
      recordMissing(`离线 ASR (${engine})`, sample.id, `抽取 16k wav 失败：${offline[engine][sample.id].reason}`, null);
    }
    continue;
  }
  for (const engine of OFFLINE_ENGINES) {
    const result = runOfflineAsr({ engineKey: engine, sampleId: sample.id, wavPath, python: offlinePython, engineNames, force: forceOffline });
    offline[engine][sample.id] = result;
    if (result.ok) log(`  离线 ${engine} ${sample.id} ${result.reused ? '复用' : '新跑'}（${result.result.words.length} 词，${result.result.wallMs ?? '—'}ms）`);
  }
}
// 同样放在缓存判定之后：复用缓存也要如实登记缺测。
if (!skipOffline) {
  for (const sample of targets) {
    for (const engine of OFFLINE_ENGINES) {
      const result = offline[engine][sample.id];
      if (result && !result.ok) {
        recordMissing(`离线 ASR (${engine})`, sample.id, result.reason,
          `${offlinePython} experiments/offline-benchmark/offline/run_asr.py --engine ${engineNames[engine] ?? engine} --wav outputs/verification/01-offline-benchmark/work/audio/${sample.id}.wav --out outputs/verification/01-offline-benchmark/raw/offline/${engine}/${sample.id}.json`);
      }
    }
  }
}

// ── 4. 本机有效片段检测 ────────────────────────────────────────────────
log('阶段 4/8 · 本机有效片段检测');
ensureDir(RAW_LOCAL_BOUNDARY_DIR);
/**
 * 口播身份：只有「已确认口播」的样本才走 ADR-0009 第 2 条的口播分支。
 * 优先采用人工标注的 `transcriptStatus`；没有标注时才退回固定样本集的分组（C 组 = 棚拍口播）。
 * 非口播镜头即使 ASR 返回了词（环境音、误识别），也不能拿词级时间去定边界。
 */
const annotationSnapshot = readJson(frozenPath) ?? readJson(draftPath);
function isSpeechConfirmed(sample) {
  const status = annotationSnapshot?.samples?.[sample.id]?.transcriptStatus;
  if (status === 'formal_speech') return true;
  if (status === 'no_formal_speech' || status === 'undetermined') return false;
  return sample.speechExpected;
}
/** @type {Record<string, any>} */
const local = {};
for (const sample of targets) {
  if (skipLocal) break;
  const target = path.join(RAW_LOCAL_BOUNDARY_DIR, `${sample.id}.json`);
  const cached = forceLocal ? null : readJson(target);
  if (cached) {
    local[sample.id] = cached;
    continue;
  }
  const probe = probeById.get(sample.id);
  if (!probe?.measured) {
    local[sample.id] = { sampleId: sample.id, status: 'failed', failure: '原片缺失，无法检测' };
    continue;
  }
  const onlineResult = online[sample.id];
  const speech = {
    status: onlineResult?.status === 'transcribed' ? 'transcribed' : (onlineResult?.status ?? 'unavailable'),
    // 词级时间始终传进去：非口播镜头要靠它识别现场口令；是否走口播分支由 speechConfirmed 决定。
    words: onlineResult?.words ?? [],
    speechConfirmed: isSpeechConfirmed(sample),
  };
  const commands = detectFilmingCommands(speech, probe.measured.durationSec * 1_000_000, sample.plannedLine);
  const result = analyzeLocalBoundary({
    sampleId: sample.id,
    file: samplePath(sample),
    durationUs: probe.measured.durationSec * 1_000_000,
    videoDurationUs: (probe.measured.videoDurationSec ?? 0) * 1_000_000,
    fingerprintDigest: probe.fingerprint?.digest ?? null,
    commands: { start: commands.start, end: commands.end },
    speech,
  });
  local[sample.id] = result;
  writeJson(target, result);
  log(`  本机 ${sample.id} ${result.status} ${result.branch} ${(result.finalRangeUs.inUs / 1e6).toFixed(2)}–${(result.finalRangeUs.outUs / 1e6).toFixed(2)}s（${result.confidence}）`);
}

// ── 5. 现行 AI 边界基线 ────────────────────────────────────────────────
log('阶段 5/8 · 现行辅助 AI 边界基线');
/** @type {Record<string, any>} */
const ai = {};
let aiModels = { ok: false, reason: '本次运行跳过' };
if (!skipAi) {
  ensureDir(RAW_AI_BOUNDARY_DIR);
  const { isolatedDataRoot, probeVisionModels, runAiBaselineSample } = await import('./lib/ai-baseline.mjs');
  try {
    const root = isolatedDataRoot();
    aiModels = probeVisionModels(root);
    log(`  视觉模型探测：${JSON.stringify(aiModels)}`);
    if (aiModels.ok && aiModels.models?.length) {
      const chosen = aiModels.models[0];
      for (const sample of targets) {
        const probe = probeById.get(sample.id);
        if (!probe?.measured) continue;
        const result = await runAiBaselineSample({
          sampleId: sample.id, file: samplePath(sample), durationUs: probe.measured.durationSec * 1_000_000,
          providerId: chosen.id, model: chosen.model, timeboxMs: aiTimeboxMs, force: forceAi, dataRoot: root,
        });
        ai[sample.id] = result;
        if (result.ok) log(`  AI ${sample.id} ${result.payload.derived?.status} ${result.payload.derived?.range ? `${(result.payload.derived.range.inUs / 1e6).toFixed(2)}–${(result.payload.derived.range.outUs / 1e6).toFixed(2)}s` : '无范围'}（${result.payload.wallMs}ms）`);
        else recordMissing('AI 边界基线', sample.id, result.reason ?? result.status, null);
      }
    } else {
      recordMissing('AI 边界基线', '全部', `生产配置里没有可用视觉模型：${aiModels.reason ?? '未列出'}`,
        'node --import ./experiments/offline-benchmark/lib/alias-hook.mjs ...（见 README 第 5 节）');
    }
  } catch (error) {
    aiModels = { ok: false, reason: error instanceof Error ? error.message : String(error) };
    recordMissing('AI 边界基线', '全部', `隔离数据根或生产代码复用失败：${aiModels.reason}`, null);
  }
} else {
  recordMissing('AI 边界基线', '全部', '本次运行用 --skip-ai 跳过', '去掉 --skip-ai 重跑');
}

// ── 6. 标注（草案 / 冻结） ─────────────────────────────────────────────
log('阶段 6/8 · 标注与冻结状态');
ensureDir(ANNOTATION_DIR);
const thresholdsDoc = JSON.parse(fs.readFileSync(path.join(EXPERIMENT_DIR, 'annotations', 'thresholds.json'), 'utf8'));
const frozen = readJson(frozenPath);
const annotation = frozen ?? readJson(draftPath) ?? buildDraftAnnotation();
const annotationSource = frozen ? 'frozen' : 'draft';
if (!frozen && !provisional) {
  console.error('拒绝出报告：没有 frozen.json（人工冻结的标注），也没有指定 --provisional 降级。');
  console.error('请先由人执行：node experiments/offline-benchmark/freeze.mjs --confirm-human --reviewer <姓名>');
  process.exit(3);
}
if (!frozen) fs.writeFileSync(draftPath, `${JSON.stringify(annotation, null, 2)}\n`, 'utf8');
const annotationCheck = validateAnnotations(annotation, frozen ? thresholdsDoc : null, { requireHumanSource: Boolean(frozen) });
log(`  标注来源：${annotationSource}；结构校验：${annotationCheck.ok ? '通过' : `未通过（${annotationCheck.problems.length} 项）`}`);

function buildDraftAnnotation() {
  const samples = {};
  for (const sample of SAMPLES) {
    const onlineResult = online[sample.id];
    const words = onlineResult?.status === 'transcribed' ? onlineResult.words ?? [] : [];
    const commands = detectFilmingCommands(
      { status: words.length ? 'transcribed' : (onlineResult?.status ?? 'unavailable'), words },
      (probeById.get(sample.id)?.measured?.durationSec ?? 0) * 1_000_000,
      sample.plannedLine,
    );
    samples[sample.id] = {
      source: 'draft',
      needsHumanReview: true,
      referenceBasis: sample.plannedLine ? 'planned_line' : 'online_asr',
      referenceTranscript: sample.plannedLine ?? (onlineResult?.text ?? ''),
      transcriptStatus: sample.speechExpected ? 'formal_speech' : 'no_formal_speech',
      sentenceStartUs: sample.speechExpected ? (words[0]?.startUs ?? null) : null,
      sentenceEndUs: sample.speechExpected ? (words.at(-1)?.endUs ?? null) : null,
      startCommand: commands.start,
      endCommand: commands.end,
      startCommandStatus: sample.commandExpected ? (commands.start ? 'present' : 'undetermined') : 'absent',
      endCommandStatus: sample.commandExpected ? (commands.end ? 'present' : 'undetermined') : 'absent',
      effectiveRange: { inUs: null, outUs: null, undetermined: true, reason: '草案：尚未由剪辑师看片标注有效片段' },
      notes: '自动生成的草稿。必须由剪辑师听写实际原声、看片标出逐端有效片段后才能冻结。',
    };
  }
  return {
    version: ANNOTATION_VERSION,
    source: 'draft',
    needsHumanReview: true,
    frozenAt: null,
    reviewer: null,
    notes: '草案标注：参考文本优先用工单表列计划口播台词，头尾时间用在线 ASR 词级时间，两者都不是人工听写。',
    samples,
  };
}

// ── 7. 评分 ────────────────────────────────────────────────────────────
log('阶段 7/8 · 评分');
const C_GROUP = SAMPLES.filter(sample => sample.group === 'C').map(sample => sample.id);

function truthOf(id) {
  return annotation.samples?.[id] ?? null;
}

/** 每个方案的统一视图：{ id, text, words, wordTimestampsAvailable, status, wallMs } */
function hypothesisFor(engine) {
  const view = {};
  for (const sample of SAMPLES) {
    if (engine === 'online-volc') {
      const result = online[sample.id];
      view[sample.id] = {
        status: result?.status ?? 'unavailable',
        text: result?.text ?? '',
        words: result?.words ?? [],
        wordTimestampsAvailable: Boolean(result?.words?.length),
        wallMs: result?.wallMs ?? null,
        coldStartMs: null, peakVramMb: null, modelDiskMb: null,
      };
    } else {
      const entry = offline[engine]?.[sample.id];
      view[sample.id] = {
        status: entry?.ok ? 'transcribed' : (entry?.status ?? 'unavailable'),
        text: entry?.ok ? entry.result.text : '',
        words: entry?.ok ? entry.result.words : [],
        wordTimestampsAvailable: Boolean(entry?.ok && entry.result.wordTimestampsAvailable),
        wallMs: entry?.ok ? entry.result.wallMs : null,
        coldStartMs: entry?.ok ? entry.result.coldStartMs : null,
        peakVramMb: entry?.ok ? entry.result.peakVramMb : null,
        modelDiskMb: entry?.ok ? entry.result.modelDiskMb : null,
        reason: entry?.ok ? null : (entry?.reason ?? null),
      };
    }
  }
  return view;
}

const engines = ['online-volc', ...OFFLINE_ENGINES];
const engineReports = {};
for (const engine of engines) {
  const view = hypothesisFor(engine);
  const perSample = [];
  for (const sample of SAMPLES) {
    const truth = truthOf(sample.id);
    const hyp = view[sample.id];
    // 方案不可用（缺测/引擎未跑/无人声）时不能算出「100% 字错率」——那是把「没有输出」伪装成「全错」。
    const unavailable = hyp.status !== 'transcribed';
    const referenceLength = truth?.transcriptStatus === 'formal_speech' && truth.referenceTranscript
      ? tokenize(truth.referenceTranscript).length : 0;
    const cer = unavailable
      ? {
          applicable: false, unavailable: true, referenceLength, recognizedLength: 0,
          substitutions: 0, insertions: 0, deletions: 0, errors: 0, rate: null,
          spuriousRecognizedLength: 0, ops: [],
        }
      : truth?.transcriptStatus === 'formal_speech' && truth.referenceTranscript
        ? characterErrorRate(truth.referenceTranscript, hyp.text)
        : { ...characterErrorRate('', hyp.text), unavailable: false };
    const domain = !unavailable && truth?.transcriptStatus === 'formal_speech'
      ? domainTermMismatches(truth.referenceTranscript, hyp.text, DOMAIN_TERMS)
      : { expectedCount: 0, matchedCount: 0, mismatchCount: 0, expectedTerms: [], matchedTerms: [] };
    const digits = !unavailable && truth?.transcriptStatus === 'formal_speech'
      ? digitMismatches(truth.referenceTranscript, hyp.text)
      : { expectedCount: 0, matchedCount: 0, mismatchCount: 0, expectedDigits: [], recognizedDigits: [] };
    const commands = detectFilmingCommands(
      { status: hyp.status, words: hyp.words },
      (probeById.get(sample.id)?.measured?.durationSec ?? 0) * 1_000_000,
      sample.plannedLine,
    );
    const commandScore = scoreCommands({
      truth: { start: truth?.startCommand ?? null, end: truth?.endCommand ?? null },
      detected: commands,
      toleranceUs: 500_000,
    });
    const sentenceHeadError = Number.isFinite(truth?.sentenceStartUs) && hyp.words.length
      ? hyp.words[0].startUs - truth.sentenceStartUs : null;
    const sentenceTailError = Number.isFinite(truth?.sentenceEndUs) && hyp.words.length
      ? hyp.words.at(-1).endUs - truth.sentenceEndUs : null;
    perSample.push({
      sampleId: sample.id, group: sample.group, status: hyp.status,
      cer, domain, digits, commands, commandScore, sentenceHeadError, sentenceTailError,
      wallMs: hyp.wallMs, wordTimestampsAvailable: hyp.wordTimestampsAvailable,
      coldStartMs: hyp.coldStartMs, peakVramMb: hyp.peakVramMb, modelDiskMb: hyp.modelDiskMb,
      reason: hyp.reason ?? null,
      hypothesisText: hyp.text,
    });
  }
  const speechSamples = perSample.filter(item => item.group === 'C');
  const applicable = speechSamples.filter(item => item.cer.applicable && item.status === 'transcribed');
  const headErrors = speechSamples.map(item => item.sentenceHeadError).filter(Number.isFinite);
  const tailErrors = speechSamples.map(item => item.sentenceTailError).filter(Number.isFinite);
  engineReports[engine] = {
    engine,
    available: perSample.some(item => item.status === 'transcribed'),
    perSample,
    cer: applicable.length ? {
      mean: applicable.reduce((sum, item) => sum + item.cer.rate, 0) / applicable.length,
      max: Math.max(...applicable.map(item => item.cer.rate)),
      totalErrors: applicable.reduce((sum, item) => sum + item.cer.errors, 0),
      totalReference: applicable.reduce((sum, item) => sum + item.cer.referenceLength, 0),
      sampleCount: applicable.length,
    } : { mean: null, max: null, totalErrors: null, totalReference: null, sampleCount: 0 },
    spurious: perSample.filter(item => !item.cer.applicable).reduce((sum, item) => sum + item.cer.spuriousRecognizedLength, 0),
    domainMismatch: speechSamples.reduce((sum, item) => sum + item.domain.mismatchCount, 0),
    domainExpected: speechSamples.reduce((sum, item) => sum + item.domain.expectedCount, 0),
    digitMismatch: speechSamples.reduce((sum, item) => sum + item.digits.mismatchCount, 0),
    digitExpected: speechSamples.reduce((sum, item) => sum + item.digits.expectedCount, 0),
    sentenceHeadMaeUs: headErrors.length ? Math.round(headErrors.reduce((sum, value) => sum + Math.abs(value), 0) / headErrors.length) : null,
    sentenceTailMaeUs: tailErrors.length ? Math.round(tailErrors.reduce((sum, value) => sum + Math.abs(value), 0) / tailErrors.length) : null,
    sentenceHeadCount: headErrors.length,
    sentenceTailCount: tailErrors.length,
    command: aggregateCommandScores(perSample.map(item => item.commandScore)),
    coldStartMsMax: Math.max(...perSample.map(item => item.coldStartMs).filter(Number.isFinite), Number.NaN),
    perClipWallMsMax: Math.max(...perSample.map(item => item.wallMs).filter(Number.isFinite), Number.NaN),
    batchWallMs: perSample.reduce((sum, item) => sum + (Number.isFinite(item.wallMs) ? item.wallMs : 0), 0),
    peakVramMbMax: Math.max(...perSample.map(item => item.peakVramMb).filter(Number.isFinite), Number.NaN),
    modelDiskMbMax: Math.max(...perSample.map(item => item.modelDiskMb).filter(Number.isFinite), Number.NaN),
    wordTimestampSamples: perSample.filter(item => item.wordTimestampsAvailable).length,
    transcribedCount: perSample.filter(item => item.status === 'transcribed').length,
  };
  // 第 2、3 阶段已经把逐条缺测记进清单，这里不再重复登记。
}

// ── 8. 边界对比 ────────────────────────────────────────────────────────
const localComparisons = [];
const aiComparisons = [];
for (const sample of SAMPLES) {
  const truth = truthOf(sample.id);
  const truthRange = truth?.effectiveRange?.undetermined ? { inUs: null, outUs: null } : { inUs: truth?.effectiveRange?.inUs ?? null, outUs: truth?.effectiveRange?.outUs ?? null };
  const localResult = local[sample.id];
  if (localResult) {
    localComparisons.push({
      ...compareBoundary({
        sampleId: sample.id, truth: truthRange,
        predicted: localResult.finalRangeUs ?? { inUs: null, outUs: null },
        confidence: localResult.confidence ?? null,
      }),
      truth: truthRange,
      predicted: localResult.finalRangeUs ?? { inUs: null, outUs: null },
      raw: localResult.rawRangeUs ?? null,
      branch: localResult.branch ?? null,
      detectorStatus: localResult.status ?? null,
      confidenceScore: localResult.confidenceScore ?? null,
      uniformMotion: Boolean(localResult.evidence?.uniformMotion),
      middleGapUs: localResult.evidence?.middleGapUs ?? null,
      reasons: localResult.reasons ?? [],
      limitations: localResult.limitations ?? [],
      wallMs: localResult.wallMs ?? null,
      meanBlockMotion: localResult.evidence?.blockMotion ?? null,
    });
  }
  const aiResult = ai[sample.id];
  if (aiResult?.ok) {
    const derived = aiResult.payload.derived;
    aiComparisons.push({
      ...compareBoundary({
        sampleId: sample.id, truth: truthRange,
        predicted: derived?.range ?? { inUs: null, outUs: null },
        confidence: derived?.status === 'complete' ? 'high' : 'review',
      }),
      truth: truthRange,
      predicted: derived?.range ?? { inUs: null, outUs: null },
      raw: derived?.rawRangeUs ?? null,
      branch: 'ai_visual',
      detectorStatus: derived?.status ?? null,
      reasons: derived?.reasons ? [derived.reasons.start, derived.reasons.end].filter(Boolean) : [],
      limitations: [],
      wallMs: aiResult.payload.wallMs ?? null,
    });
  }
}
const localAggregate = aggregateBoundary(localComparisons);
const aiAggregate = aggregateBoundary(aiComparisons);

// ── 9. 门槛 ────────────────────────────────────────────────────────────
const offlineReports = OFFLINE_ENGINES.map(engine => engineReports[engine]).filter(report => report?.available);
const worstOfflineCer = offlineReports.length
  ? Math.max(...offlineReports.map(report => (Number.isFinite(report.cer.max) ? report.cer.max : Number.NaN)))
  : null;
const onlineReport = engineReports['online-volc'];
const onlineCer = Number.isFinite(onlineReport?.cer.max) ? onlineReport.cer.max : null;
const relativeGain = Number.isFinite(onlineCer) && onlineCer > 0 && Number.isFinite(worstOfflineCer)
  ? (onlineCer - worstOfflineCer) / onlineCer : null;
const measuredEdgeErrors = [...localComparisons.filter(item => item.status === 'measured').flatMap(item => [item.inEdge.errorUs, item.outEdge.errorUs])].filter(Number.isFinite);
const edgeStats = errorStats(measuredEdgeErrors);
const aiEdgeErrors = [...aiComparisons.filter(item => item.status === 'measured').flatMap(item => [item.inEdge.errorUs, item.outEdge.errorUs])].filter(Number.isFinite);
const aiEdgeStats = errorStats(aiEdgeErrors);
const reviewRate = localComparisons.length ? localComparisons.filter(item => item.confidence === 'review').length / localComparisons.length : null;

const actuals = {
  'asr.cer.offlineMax': Number.isFinite(worstOfflineCer) ? worstOfflineCer : null,
  'asr.cer.online': onlineCer,
  'asr.cer.relativeGainOverOnline': relativeGain,
  'asr.sentenceHeadTailMaeUs': Math.max(
    ...offlineReports.map(report => Math.max(report.sentenceHeadMaeUs ?? 0, report.sentenceTailMaeUs ?? 0)), Number.NaN),
  'asr.command.startHitRate': offlineReports.length ? Math.min(...offlineReports.map(report => report.command.startHitRate ?? Number.NaN)) : null,
  'asr.command.endHitRate': offlineReports.length ? Math.min(...offlineReports.map(report => report.command.endHitRate ?? Number.NaN)) : null,
  'asr.command.falsePositiveRate': offlineReports.length ? Math.max(...offlineReports.map(report => report.command.falsePositiveRate ?? Number.NaN)) : null,
  'asr.coldStartMsMax': offlineReports.length ? Math.max(...offlineReports.map(report => report.coldStartMsMax), Number.NaN) : null,
  'asr.perClipWallMsMax': offlineReports.length ? Math.max(...offlineReports.map(report => report.perClipWallMsMax), Number.NaN) : null,
  'asr.batchWallMsMax': offlineReports.length ? Math.max(...offlineReports.map(report => report.batchWallMs), Number.NaN) : null,
  'asr.peakVramMbMax': offlineReports.length ? Math.max(...offlineReports.map(report => report.peakVramMbMax), Number.NaN) : null,
  'asr.modelDiskMbMax': offlineReports.length ? Math.max(...offlineReports.map(report => report.modelDiskMbMax), Number.NaN) : null,
  'localBoundary.edgeMaeUs': edgeStats.maeUs,
  'localBoundary.edgeP90Us': edgeStats.p90AbsUs,
  'localBoundary.wrongDirectCount': localAggregate.wrongDirectCount,
  'localBoundary.reviewRate': reviewRate,
  'localBoundary.relativeMaeVsAiUs': Number.isFinite(edgeStats.maeUs) && Number.isFinite(aiEdgeStats.maeUs) ? edgeStats.maeUs - aiEdgeStats.maeUs : null,
  'localBoundary.batchWallMsMax': localComparisons.reduce((sum, item) => sum + (Number.isFinite(item.wallMs) ? item.wallMs : 0), 0) || null,
};
for (const key of Object.keys(actuals)) if (!Number.isFinite(actuals[key])) actuals[key] = null;

const evaluated = evaluateAll(thresholdsDoc, actuals, {
  onlineAvailable: Boolean(onlineReport?.available),
  aiBaselineAvailable: aiComparisons.length > 0,
});

// ── 10. SRT ────────────────────────────────────────────────────────────
log('阶段 8/8 · SRT 与报告');
ensureDir(SRT_DIR);
const srtIndex = [];
for (const engine of engines) {
  for (const id of C_GROUP) {
    const view = hypothesisFor(engine)[id];
    const srt = srtForSample({
      sampleId: id, engine,
      words: view.words, text: view.text,
      wordTimestampsAvailable: view.wordTimestampsAvailable,
      reason: view.reason,
    });
    if (srt.content) {
      const target = assertWritable(path.join(SRT_DIR, `${engine}-${id}.srt`));
      fs.writeFileSync(target, srt.content, 'utf8');
    }
    srtIndex.push(srt);
  }
}

// ── 11. 报告 ───────────────────────────────────────────────────────────
const runLogLines = (generatedAt) => [`# 运行日志 · 工单 01 离线对照实验`, '', `生成时间：${generatedAt}`, '', '```', ...runLog, '```', ''].join('\n');

const environmentSection = [
  `- 平台：${manifest.environment.platform} / ${manifest.environment.arch}，CPU ${manifest.environment.cpuModel ?? '—'}（${manifest.environment.cpus} 线程），内存 ${manifest.environment.totalMemoryMiB} MiB`,
  `- Node：${manifest.environment.node}`,
  `- ffmpeg：${manifest.environment.ffmpeg}`,
  `- ffprobe：${manifest.environment.ffprobe}`,
  `- 离线解释器：\`${offlinePython}\``,
  `- 离线引擎目录映射：${Object.entries(engineNames).map(([key, value]) => `\`${key}\` → \`${value ?? '未发现'}\``).join('、')}`,
  `- 视觉模型（现行 AI 基线）：${aiModels.ok && aiModels.models?.length ? aiModels.models.map(model => `\`${model.id}\`/\`${model.model}\``).join('、') : `未配置（${aiModels.reason ?? '—'}）`}`,
  '- 隔离数据根：`CREATIVE_STUDIO_DATA_ROOT` 指向 `outputs/verification/01-offline-benchmark/work/ai-baseline-root`（生产 SQLite 的只读副本）',
  '- 原片目录：全程只读；本实验未复制、移动、改名或写入任何原片',
  '- 计分口径：字错率 =（插入 + 删除 + 替换）÷ 参考字数；token = 汉字逐字、拉丁字母串与数字串各 1 个；归一化复用生产 `speechContent`',
  '- 边界口径：有方向偏差 = 预测 − 人工；出点一律减 1 秒，入点仅在素材 0 秒边沿时加 1 秒（ADR-0009 第 4 条）',
].join('\n');

const manifestSection = [
  table(
    ['编号', '组', '表列时长', '实测时长', '差', '分辨率', '帧率', '编码', '音轨'],
    manifest.samples.map(sample => [
      sample.id, sample.group,
      sample.listed.durationSec.toFixed(2),
      sample.measured ? sample.measured.durationSec.toFixed(3) : '缺测',
      sample.deltas ? formatSeconds(sample.deltas.durationSec * 1_000_000) : '—',
      sample.measured ? `${sample.measured.width}×${sample.measured.height}` : '—',
      sample.measured ? sample.measured.fps.toFixed(2) : '—',
      sample.measured?.videoCodec ?? '—',
      sample.measured ? (sample.measured.hasAudio ? `${sample.measured.audioStreams.length} 路` : '无') : '—',
    ]),
  ),
  '',
  `表列合计 **${manifest.totals.listedTotalSec} 秒**，ffprobe 实测合计 **${manifest.totals.measuredTotalSec} 秒**，差 **${manifest.totals.deltaSec} 秒**；` +
    `最大单条偏差 ${manifest.totals.maxAbsDurationDeltaSec} 秒，偏差 ≥0.05 秒的样本 ${manifest.totals.durationMismatchSampleCount} 条。`,
  '',
  '> 容器时长与视频流时长分别记录：iPhone 摄制的 4K 素材视频流普遍比容器短 0.3–0.5 秒（音频流补尾）。',
  '> ADR-0009 的「真实视频流结束」用视频流时长，字错率与 ASR 词级时间校验用容器时长。',
].join('\n');

function engineTableHtml(report) {
  return [
    `### ${report.engine}`,
    '',
    table(
      ['指标', '实测值'],
      [
        ['有正式口播的样本数', `${report.cer.sampleCount} / ${C_GROUP.length}`],
        ['平均字错率', report.cer.mean == null ? '不适用' : formatRatio(report.cer.mean)],
        ['最差单条字错率', report.cer.max == null ? '不适用' : formatRatio(report.cer.max)],
        ['总错误数 / 总参考字数', report.cer.totalErrors == null ? '不适用' : `${report.cer.totalErrors} / ${report.cer.totalReference}`],
        ['无正式口播样本的误识别字数', `${report.spurious}`],
        ['专词差错 / 应出现专词', `${report.domainMismatch} / ${report.domainExpected}`],
        ['数字差错 / 应出现数字片段', `${report.digitMismatch} / ${report.digitExpected}`],
        ['整句开口偏差 MAE', report.sentenceHeadMaeUs == null ? '缺测' : `${(report.sentenceHeadMaeUs / 1000).toFixed(0)} ms（${report.sentenceHeadCount} 条）`],
        ['整句说完偏差 MAE', report.sentenceTailMaeUs == null ? '缺测' : `${(report.sentenceTailMaeUs / 1000).toFixed(0)} ms（${report.sentenceTailCount} 条）`],
        ['开拍口令命中', `${report.command.startHitCount} / ${report.command.startCommandTruthCount}`],
        ['停拍口令命中', `${report.command.endHitCount} / ${report.command.endCommandTruthCount}`],
        ['无口令端误报', `${report.command.falsePositiveCount} / ${report.command.noCommandSideCount}`],
        ['字级时间可用样本数', `${report.wordTimestampSamples} / 24`],
        ['冷启动', Number.isFinite(report.coldStartMsMax) ? formatMs(report.coldStartMsMax) : '缺测'],
        ['单条最慢', Number.isFinite(report.perClipWallMsMax) ? formatMs(report.perClipWallMsMax) : '缺测'],
        ['全批合计', formatMs(report.batchWallMs)],
        ['显存峰值', Number.isFinite(report.peakVramMbMax) ? formatMiB(report.peakVramMbMax) : '缺测'],
        ['模型硬盘占用', Number.isFinite(report.modelDiskMbMax) ? formatMiB(report.modelDiskMbMax) : '缺测'],
      ],
    ),
    '',
    '**逐条字错率**',
    '',
    table(
      ['编号', '状态', '参考字数', '错/插/删/替', '字错率', '专词差错', '数字差错', '开拍', '停拍', '耗时'],
      report.perSample.filter(item => item.group === 'C').map(item => [
        item.sampleId, item.status, item.cer.referenceLength,
        item.cer.unavailable ? '—' : `${item.cer.errors}/${item.cer.insertions}/${item.cer.deletions}/${item.cer.substitutions}`,
        item.cer.applicable ? formatRatio(item.cer.rate) : (item.cer.unavailable ? '不适用（方案缺测）' : '不适用'),
        item.domain.mismatchCount, item.digits.mismatchCount,
        item.commandScore.details[0].outcome, item.commandScore.details[1].outcome,
        Number.isFinite(item.wallMs) ? formatMs(item.wallMs) : '—',
      ]),
    ),
  ].join('\n');
}

const asrSection = [
  '> 参考文本：草案模式下优先使用工单表列**计划口播台词**（拍摄资料），不是剪辑师听写的实际原声。',
  '> 因此下面的字错率是「相对计划台词」的偏差，包含了「实际拍摄改了词」的可能，只能作为量级参考。',
  '',
  '> **整句头尾偏差在草案模式下是构造性的 0**：草案的 `sentenceStartUs` / `sentenceEndUs` 直接取自在线 ASR 词级时间，',
  '> 所以「在线方案整句开口/说完偏差 = 0 ms」证明的是标注来源，不是准确度。必须由剪辑师手工标头尾后重跑才有意义。',
  '',
  '> 方案不可用（缺测 / 引擎未跑 / 无人声）时，字错率记「不适用」而**不是 100%** —— 没有输出不等于全错。',
  '',
  ...engines.map(engine => engineTableHtml(engineReports[engine])),
  '',
  '**字幕文件（V01–V06，可直接挂片核对嘴型）**',
  '',
  table(
    ['方案', '样本', '状态', '行数', '说明'],
    srtIndex.map(item => [item.engine, item.sampleId, item.status, item.cueCount, item.reason ?? '已生成']),
  ),
].join('\n');

const localSection = [
  '**本机算法**：`local-steady-visual/1` —— 64×64 / 10 fps 灰度帧序列上计算逐帧亮度、黑场比例、拉普拉斯方差（清晰度），',
  '以及 8×8 块平均绝对差（区分机位运动与主体运动）；结合在线 ASR 词级时间里的现场口令定位端点。',
  '',
  '**与 ADR-0009 的关系**：本实验只测量，不替换现行规则。端点证据充分的一端直接采用，另一端按 ADR-0009 第 4 条做确定性偏移',
  '（出点一律减 1 秒；入点仅在落到素材 0 秒边沿时加 1 秒）。口播与现场口令分支的偏移为零。',
  '',
  table(
    ['编号', '分支', '状态', '入点（µs / 秒）', '出点（µs / 秒）', '时长', '置信度', '得分', '整段均匀', '中间废片', '耗时'],
    localComparisons.map(item => [
      item.sampleId, item.branch ?? '—', item.detectorStatus ?? '—',
      `${item.predicted?.inUs ?? '—'} / ${Number.isFinite(item.predicted?.inUs) ? (item.predicted.inUs / 1e6).toFixed(3) : '—'}s`,
      `${item.predicted?.outUs ?? '—'} / ${Number.isFinite(item.predicted?.outUs) ? (item.predicted.outUs / 1e6).toFixed(3) : '—'}s`,
      item.predicted && Number.isFinite(item.predicted.inUs) && Number.isFinite(item.predicted.outUs)
        ? `${((item.predicted.outUs - item.predicted.inUs) / 1e6).toFixed(2)}s` : '—',
      item.confidence === 'high' ? '高（直出）' : item.confidence === 'review' ? '低（需复核）' : '缺测',
      Number.isFinite(item.confidenceScore) ? item.confidenceScore.toFixed(3) : '—',
      item.uniformMotion ? '是' : '否',
      Number.isFinite(item.middleGapUs) ? `${(item.middleGapUs / 1e6).toFixed(2)}s` : '—',
      Number.isFinite(item.wallMs) ? formatMs(item.wallMs) : '—',
    ]),
  ),
  '',
  '**逐条判定依据**',
  '',
  ...localComparisons.map(item => `- **${item.sampleId}**（${item.branch ?? '—'} / ${item.detectorStatus ?? '—'}）：${(item.reasons ?? []).join('；') || '（无）'}`),
  '',
  '**逐端对比人工端点**',
  '',
  renderBoundaryTable(localComparisons),
  '',
  '**误差分布（入出点合并）**',
  '',
  localAggregate.measuredCount === 0
    ? '> 人工端点全部未定（草案标注），因此**无法计算边界误差**。上表只给出本机自己的绝对时间码与置信度分级；' +
      '这不等于零误差，也不等于通过 —— 必须先由剪辑师看片标出逐端人工有效片段并冻结，才可能得到误差分布。'
    : renderDistributionTable('本机', edgeStats),
  '',
  `直出 / 转交复核 / 错误直出：**${localAggregate.correctDirectCount} / ${localAggregate.reviewRequiredCount} / ${localAggregate.wrongDirectCount}** 条；` +
    `人工端点未定单列 **${localAggregate.undeterminedCount}** 条；本机边界计算耗时 **${formatMs(actuals['localBoundary.batchWallMsMax'])}**（ffmpeg 抽帧统计已缓存，首次解码约 3.5 分钟）。`,
  '',
  '**已知盲区（本机算法的诚实边界）**',
  '',
  ...[...new Set(localComparisons.flatMap(item => item.limitations))].map(item => `- ${item}`),
].join('\n');

const localPredictionById = new Map(localComparisons.map(item => [item.sampleId, item]));
const localVsAiRows = aiComparisons
  .map(item => {
    const localItem = localPredictionById.get(item.sampleId);
    if (!localItem || !Number.isFinite(item.predicted?.inUs) || !Number.isFinite(localItem.predicted?.inUs)) return null;
    return [
      item.sampleId,
      formatTimecode(localItem.predicted.inUs),
      formatTimecode(item.predicted.inUs),
      formatSeconds(item.predicted.inUs - localItem.predicted.inUs),
      formatTimecode(localItem.predicted.outUs),
      formatTimecode(item.predicted.outUs),
      formatSeconds(item.predicted.outUs - localItem.predicted.outUs),
      localItem.confidence === 'high' ? '本机直出' : '本机需复核',
    ];
  })
  .filter(Boolean);

const aiSection = aiComparisons.length
  ? [
      `复用生产代码 \`lib/media-core/adapters/video-analysis.ts\`（方法 \`boundary-frames/5\` + \`material-visual-boundary/1\`），` +
        `在隔离数据根上以只读方式跑现行视觉模型。`,
      '',
      renderBoundaryTable(aiComparisons, { predictedLabel: '现行 AI' }),
      '',
      aiAggregate.measuredCount === 0
        ? '> 人工端点全部未定，因此本表只列**两套方法各自的绝对时间码**，误差列与直出/复核/错误直出分类都无法计算（不是零误差）。'
        : renderDistributionTable('现行 AI', aiEdgeStats),
      '',
      '**本机 vs 现行 AI：同一条素材的端点差异**（差值 = 现行 AI − 本机；这一列不依赖人工端点，可直接看两套方法差多少）',
      '',
      localVsAiRows.length
        ? table(['编号', '本机入点', 'AI 入点', '入点差', '本机出点', 'AI 出点', '出点差', '本机分级'], localVsAiRows)
        : '（没有可对比的样本）',
      '',
      `整批耗时 **${formatMs(aiComparisons.reduce((sum, item) => sum + (item.wallMs ?? 0), 0))}**；` +
        `直出 / 转交复核 / 错误直出：**${aiAggregate.correctDirectCount} / ${aiAggregate.reviewRequiredCount} / ${aiAggregate.wrongDirectCount}** 条。`,
    ].join('\n')
  : [
      '**缺测。** 现行辅助 AI 边界基线本次没有跑出可用结果。',
      '',
      `- 视觉模型探测：${aiModels.ok ? JSON.stringify(aiModels.models) : (aiModels.reason ?? '未配置')}`,
      '- 阻塞点：见第 4 节缺测清单。',
      '',
      '**后果**：无法判断本机方法与现行 AI 的相对表现；`localBoundary.relativeMaeVsAiUs` 只能判「证据不足」，',
      '即便绝对门槛全部通过，也**不得**据此解锁工单 07。',
    ].join('\n');

const badcases = localComparisons
  .filter(item => item.status === 'measured' && (item.inEdge.verdict === 'wrong_direct' || item.outEdge.verdict === 'wrong_direct'))
  .slice(0, 12);
const badcaseRows = badcases.flatMap(item => {
  const rows = [];
  if (item.inEdge.verdict === 'wrong_direct') {
    rows.push([item.sampleId, '入点', formatTimecode(item.truth.inUs), formatTimecode(item.predicted.inUs), formatSeconds(item.inEdge.errorUs), formatSeconds(Math.abs(item.inEdge.errorUs)), item.inEdge.reason]);
  }
  if (item.outEdge.verdict === 'wrong_direct') {
    rows.push([item.sampleId, '出点', formatTimecode(item.truth.outUs), formatTimecode(item.predicted.outUs), formatSeconds(item.outEdge.errorUs), formatSeconds(Math.abs(item.outEdge.errorUs)), item.outEdge.reason]);
  }
  return rows;
});
const badcaseSection = badcaseRows.length
  ? [
      table(['编号', '端', '人工', '本机', '有方向偏差', '绝对误差', '说明'], badcaseRows),
      '',
      `起止帧图片目录：\`${path.relative(process.cwd(), BADCASE_DIR)}\`（本机环境无可用截图时以时间码索引代替，可直接在原片里跳转核对）。`,
    ].join('\n')
  : '本次运行没有「错误直出」坏例（人工端点未定的样本单列在第 6 节，不计入坏例）。';

const report = renderTemplate(loadTemplate(), {
  PROVISIONAL_BANNER: renderProvisionalBanner(!frozen),
  ENGINE_A_LABEL: '离线模型 A',
  GENERATED_AT: new Date().toISOString(),
  FINAL_VERDICT: `> **最终结论：待人工验收。** 本报告不替剪辑师签字${frozen ? '' : '；本次为草案标注运行，结论不可用于上线判定'}。`,
  SUMMARY: [
    `- 样本覆盖：${manifest.totals.presentCount}/${manifest.totals.sampleCount} 条（缺 ${manifest.totals.missing.length} 条）。`,
    `- 在线识别：${onlineReport?.available ? `可用，平均字错率 ${formatRatio(onlineReport.cer.mean)}` : '缺测'}。`,
    `- 离线识别：${offlineReports.length ? offlineReports.map(report => `\`${report.engine}\` 平均字错率 ${formatRatio(report.cer.mean)}、最慢 ${formatMs(report.perClipWallMsMax)}`).join('；') : '全部缺测'}。`,
    `- 本机边界：${localAggregate.measuredCount === 0 ? '24 条全部给出绝对时间码，但人工端点未定，误差无法计算（不等于零误差）' : `平均绝对误差 ${formatSeconds(edgeStats.maeUs)}、P90 ${formatSeconds(edgeStats.p90AbsUs)}、错误直出 ${localAggregate.wrongDirectCount} 条、转交复核 ${localAggregate.reviewRequiredCount} 条`}。`,
    `- 本机置信度分级：高置信度直出 ${localComparisons.filter(item => item.confidence === 'high').length} 条、疑难需复核 ${localComparisons.filter(item => item.confidence === 'review').length} 条。`,
    `- 现行 AI 边界基线：${aiComparisons.length ? `${aiComparisons.length} 条有结果` : '缺测'}。`,
    `- 门槛：通过 ${evaluated.counts[VERDICT.PASS] ?? 0}、未通过 ${evaluated.counts[VERDICT.FAIL] ?? 0}、证据不足 ${evaluated.counts[VERDICT.INSUFFICIENT] ?? 0}、待定 ${evaluated.counts[VERDICT.PENDING] ?? 0}；机械状态 \`${evaluated.status}\`。`,
    `- 缺测项：${missing.length} 条（详见第 4 节）。`,
  ].join('\n'),
  ENVIRONMENT: environmentSection,
  MANIFEST: manifestSection,
  MISSING: renderMissingTable(missing),
  ASR: asrSection,
  LOCAL_BOUNDARY: localSection,
  AI_BASELINE: aiSection,
  THRESHOLDS: renderThresholdTable(evaluated),
  BADCASES: badcaseSection,
  CHECKLIST: renderChecklistTable(SAMPLE_IDS),
  REPRODUCE: [
    '```powershell',
    '# 1) 生成样本清单（ffprobe 实测）',
    'node experiments/offline-benchmark/manifest.mjs',
    '',
    '# 2) 预热帧统计缓存（4K 解码较慢，可复用）',
    'node experiments/offline-benchmark/local-boundary/warm.mjs',
    '',
    '# 3) 端到端跑一遍（草案标注，非人工冻结）',
    'node experiments/offline-benchmark/run-benchmark.mjs --provisional',
    '',
    '# 4) 剪辑师听写并看片标注后冻结（只能由人执行）',
    'node experiments/offline-benchmark/freeze.mjs --check',
    'node experiments/offline-benchmark/freeze.mjs --confirm-human --reviewer "<姓名>"',
    '',
    '# 5) 用冻结标注重跑评分与报告',
    'node experiments/offline-benchmark/run-benchmark.mjs',
    '```',
    '',
    `纯逻辑测试：\`node scripts/live-mixcut-port/run-tests.mjs scripts/offline-benchmark-text.test.ts scripts/offline-benchmark-boundary.test.ts\``,
    '',
    `结构校验：${annotationCheck.ok ? '通过' : `未通过（${annotationCheck.problems.length} 项：${annotationCheck.problems.slice(0, 5).join('；')}）`}`,
  ].join('\n'),
  CONCLUSION: renderConclusionBlock(evaluated, { provisional: !frozen }),
});

ensureDir(OUTPUT_DIR);
fs.writeFileSync(assertWritable(path.join(OUTPUT_DIR, 'report.md')), report, 'utf8');
fs.writeFileSync(assertWritable(path.join(OUTPUT_DIR, 'run-log.md')), runLogLines(new Date().toISOString()), 'utf8');
writeJson(path.join(OUTPUT_DIR, 'scoring.json'), {
  generatedAt: new Date().toISOString(),
  annotationSource,
  engines: Object.fromEntries(engines.map(engine => [engine, {
    available: engineReports[engine].available,
    cer: engineReports[engine].cer,
    spurious: engineReports[engine].spurious,
    domainMismatch: engineReports[engine].domainMismatch,
    digitMismatch: engineReports[engine].digitMismatch,
    sentenceHeadMaeUs: engineReports[engine].sentenceHeadMaeUs,
    sentenceTailMaeUs: engineReports[engine].sentenceTailMaeUs,
    command: engineReports[engine].command,
    coldStartMsMax: Number.isFinite(engineReports[engine].coldStartMsMax) ? engineReports[engine].coldStartMsMax : null,
    perClipWallMsMax: Number.isFinite(engineReports[engine].perClipWallMsMax) ? engineReports[engine].perClipWallMsMax : null,
    batchWallMs: engineReports[engine].batchWallMs,
    peakVramMbMax: Number.isFinite(engineReports[engine].peakVramMbMax) ? engineReports[engine].peakVramMbMax : null,
    modelDiskMbMax: Number.isFinite(engineReports[engine].modelDiskMbMax) ? engineReports[engine].modelDiskMbMax : null,
    wordTimestampSamples: engineReports[engine].wordTimestampSamples,
  }])),
  localBoundary: { aggregate: localAggregate, edgeStats },
  aiBaseline: { aggregate: aiAggregate, edgeStats: aiEdgeStats, models: aiModels },
  thresholds: evaluated,
  actuals,
  missing,
});

log(`报告已写入 ${path.join(OUTPUT_DIR, 'report.md')}`);
log(`门槛：通过 ${evaluated.counts[VERDICT.PASS] ?? 0} / 未通过 ${evaluated.counts[VERDICT.FAIL] ?? 0} / 证据不足 ${evaluated.counts[VERDICT.INSUFFICIENT] ?? 0} / 待定 ${evaluated.counts[VERDICT.PENDING] ?? 0}；机械状态 ${evaluated.status}`);
console.log(`\n完成。报告：${path.join(OUTPUT_DIR, 'report.md')}`);
console.log(`缺测 ${missing.length} 条；门槛机械状态 ${evaluated.status}`);
