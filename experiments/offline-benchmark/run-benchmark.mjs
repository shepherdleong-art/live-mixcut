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
  RAW_LOCAL_BOUNDARY_DIR, RAW_ONLINE_DIR, SRT_DIR, DEFAULT_OFFLINE_PYTHON, SHARED_OFFLINE_DIR,
} from './lib/paths.mjs';
import { assertWritable } from './lib/guard.mjs';
import { SAMPLES, samplePath, DOMAIN_TERMS } from './lib/samples.mjs';
import { buildManifest, writeManifest } from './manifest.mjs';
import { loadVolcEnv, transcribeOnline, ensureAsrWav } from './lib/online-asr.mjs';
import { discoverEngineNames, readEngineSummary, runOfflineAsr } from './lib/offline-asr.mjs';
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
// 门槛文档先读：缺测清单和报告都要引用「当前文件里到底有多少项」，不能写死数字。
const thresholdsDoc = JSON.parse(fs.readFileSync(path.join(EXPERIMENT_DIR, 'annotations', 'thresholds.json'), 'utf8'));
const THRESHOLD_COUNT = thresholdsDoc.items.length;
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

/** 报告里用的引擎显示名：逻辑键 + 真实目录名 + 实际模型变体。 */
function engineLabel(engine) {
  if (engine === 'online-volc') return '现行在线识别（火山 SeedASR）';
  const name = engineNames[engine] ?? '未发现';
  const summary = readEngineSummary(engine, engineNames);
  const variant = summary?.modelLabel ? ` · ${summary.modelLabel}` : '';
  return `离线${engine === 'engine-a' ? 'A' : 'B'} ${name}${variant}`;
}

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
// 范围性缺测与实现限制：这些不是「跑失败」，而是本轮**没有覆盖**，必须点名写进报告。
recordMissing('离线模型变体', 'qwen3-asr 1.7B',
  '本轮只实测 0.6B 变体；1.7B 未下载、未运行。选型若要比较「更大变体的准确率/显存代价」，需要另跑一轮',
  'I:\\asr-bench-venv\\Scripts\\python.exe experiments/offline-benchmark/offline/run_batch.py --engine qwen3-asr-1.7b（该变体尚未接入契约）');
recordMissing('离线识别实现限制', 'fireredasr2 全部 24 条',
  'FireRedASR2-AED 不做标点恢复，输出无句读；生产口令判定要求「孤立成句且有词级时间」，无标点时几乎无法成立，口令命中率会被系统性压低',
  null);
{
  const noWordIds = SAMPLES.filter(sample => {
    const entry = offline.fireredasr2?.[sample.id];
    return entry?.ok && !entry.result.wordTimestampsAvailable;
  }).map(sample => sample.id);
  if (noWordIds.length) {
    recordMissing('字级时间', `fireredasr2 ${noWordIds.join('、')}`,
      '模型未识别出任何文本（无语音 / 纯环境音），没有字级时间可给，因此这 3 条不能生成挂片字幕，也不参与整句头尾与口令判定',
      null);
  }
}
recordMissing('人工标注冻结', `全部 24 条 + ${THRESHOLD_COUNT} 项门槛`,
  '当前是 draft.json（source=draft、needsHumanReview=true），门槛全部 status=pending；所有「相对人工答案」的门槛（字错率绝对值、头尾偏差、口令命中、边界误差）只能判「证据不足」或「待定」，不能判上线通过',
  'node experiments/offline-benchmark/freeze.mjs --confirm-human --reviewer "<姓名>"');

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
/** @type {ReturnType<typeof import('./lib/ai-baseline.mjs').isolatedDataRoot> | null} */
let aiDataRootInfo = null;
/** 生产 `lib/data-root.ts` 在隔离 env 下实际解析到的目录；null 表示探测没返回。 */
let aiDataRootResolved = null;
if (!skipAi) {
  ensureDir(RAW_AI_BOUNDARY_DIR);
  const { isolatedDataRoot, probeVisionModels, runAiBaselineSample } = await import('./lib/ai-baseline.mjs');
  try {
    const snapshot = isolatedDataRoot();
    aiDataRootInfo = snapshot;
    const root = snapshot.root;
    log(`  隔离数据根：${root}（快照方式 ${snapshot.snapshotMethod}，${snapshot.snapshotBytes ?? '—'} 字节）`);
    aiModels = probeVisionModels(root);
    aiDataRootResolved = aiModels.resolvedDataRoot ?? null;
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
  const maxOf = (values) => {
    const finite = values.filter(value => Number.isFinite(value));
    return finite.length ? Math.max(...finite) : null;
  };
  const summary = engine === 'online-volc' ? null : readEngineSummary(engine, engineNames);
  const engineSummary = summary
    ? {
        modelLabel: summary.modelLabel ?? null,
        alignerLabel: summary.alignerLabel ?? null,
        coldStartMs: Number.isFinite(Number(summary.coldStartMs)) ? Number(summary.coldStartMs) : null,
        coldStartDefinition: summary.coldStartDefinition ?? null,
        totalWallMs: Number.isFinite(Number(summary.totalWallMs)) ? Number(summary.totalWallMs) : null,
        engineProcessWallMs: Number.isFinite(Number(summary.engineProcessWallMs)) ? Number(summary.engineProcessWallMs) : null,
        totalFfmpegExtractSeconds: Number.isFinite(Number(summary.totalFfmpegExtractSeconds)) ? Number(summary.totalFfmpegExtractSeconds) : null,
        rtf: Number.isFinite(Number(summary.rtf)) ? Number(summary.rtf) : null,
        maxPeakVramMb: Number.isFinite(Number(summary.maxPeakVramMb)) ? Number(summary.maxPeakVramMb) : null,
        modelDiskMb: Number.isFinite(Number(summary.modelDiskMb)) ? Number(summary.modelDiskMb) : null,
        engineVersion: summary.engineVersion ?? null,
        warmupNote: summary.warmupNote ?? null,
        wordTimestampSamples: Number.isFinite(Number(summary.wordTimestampSamples)) ? Number(summary.wordTimestampSamples) : null,
      }
    : null;
  engineReports[engine] = {
    engine,
    label: engineLabel(engine),
    engineSummary,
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
    spuriousSamples: perSample.filter(item => !item.cer.applicable && item.cer.spuriousRecognizedLength > 0)
      .map(item => ({ sampleId: item.sampleId, chars: item.cer.spuriousRecognizedLength, text: item.hypothesisText })),
    hallucinatedOnNoSpeech: perSample.filter(item => item.group !== 'C' && item.status === 'transcribed' && item.cer.spuriousRecognizedLength > 0)
      .map(item => ({ sampleId: item.sampleId, chars: item.cer.spuriousRecognizedLength, text: item.hypothesisText })),
    silentOnNoSpeech: perSample.filter(item => item.group !== 'C' && (item.status !== 'transcribed' || item.cer.spuriousRecognizedLength === 0))
      .map(item => item.sampleId),
    domainMismatch: speechSamples.reduce((sum, item) => sum + item.domain.mismatchCount, 0),
    domainExpected: speechSamples.reduce((sum, item) => sum + item.domain.expectedCount, 0),
    digitMismatch: speechSamples.reduce((sum, item) => sum + item.digits.mismatchCount, 0),
    digitExpected: speechSamples.reduce((sum, item) => sum + item.digits.expectedCount, 0),
    domainDetail: speechSamples.filter(item => item.domain.mismatchCount > 0)
      .map(item => ({ sampleId: item.sampleId, missing: item.domain.expectedTerms.filter(term => !item.domain.matchedTerms.includes(term)) })),
    digitDetail: speechSamples.filter(item => item.digits.mismatchCount > 0)
      .map(item => ({ sampleId: item.sampleId, expected: item.digits.expectedDigits, recognized: item.digits.recognizedDigits })),
    sentenceHeadMaeUs: headErrors.length ? Math.round(headErrors.reduce((sum, value) => sum + Math.abs(value), 0) / headErrors.length) : null,
    sentenceTailMaeUs: tailErrors.length ? Math.round(tailErrors.reduce((sum, value) => sum + Math.abs(value), 0) / tailErrors.length) : null,
    sentenceHeadSignedUs: headErrors.length ? Math.round(headErrors.reduce((sum, value) => sum + value, 0) / headErrors.length) : null,
    sentenceTailSignedUs: tailErrors.length ? Math.round(tailErrors.reduce((sum, value) => sum + value, 0) / tailErrors.length) : null,
    sentenceHeadCount: headErrors.length,
    sentenceTailCount: tailErrors.length,
    command: aggregateCommandScores(perSample.map(item => item.commandScore)),
    coldStartMsMax: maxOf(perSample.map(item => item.coldStartMs)),
    perClipWallMsMax: maxOf(perSample.map(item => item.wallMs)),
    perClipWallMsMin: perSample.map(item => item.wallMs).filter(Number.isFinite).length
      ? Math.min(...perSample.map(item => item.wallMs).filter(Number.isFinite)) : null,
    batchWallMs: perSample.reduce((sum, item) => sum + (Number.isFinite(item.wallMs) ? item.wallMs : 0), 0),
    totalAudioSeconds: perSample.reduce((sum, item) => sum + (item.audioSeconds ?? 0), 0),
    peakVramMbMax: maxOf(perSample.map(item => item.peakVramMb)),
    modelDiskMbMax: maxOf(perSample.map(item => item.modelDiskMb)),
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
/** 只对有限值取极值；全缺时返回 null（绝不把 NaN 塞进 Math.max 把整批结果毒掉）。 */
const maxOf = (values) => {
  const finite = values.filter(value => Number.isFinite(value));
  return finite.length ? Math.max(...finite) : null;
};
const minOf = (values) => {
  const finite = values.filter(value => Number.isFinite(value));
  return finite.length ? Math.min(...finite) : null;
};

const offlineReports = OFFLINE_ENGINES.map(engine => engineReports[engine]).filter(report => report?.available);
const worstOfflineCer = maxOf(offlineReports.map(report => report.cer.max));
const onlineReport = engineReports['online-volc'];
const onlineCer = Number.isFinite(onlineReport?.cer.max) ? onlineReport.cer.max : null;
/** 选型视角：离线里**最好**的那个引擎，才是会被真正采用、拿来和在线比的方案。 */
const bestOfflineReport = offlineReports.length
  ? offlineReports.reduce((best, report) => (Number.isFinite(report.cer.mean) && (!Number.isFinite(best.cer.mean) || report.cer.mean < best.cer.mean) ? report : best))
  : null;
const onlineCerMean = Number.isFinite(onlineReport?.cer.mean) ? onlineReport.cer.mean : null;
// 门槛取「最优离线引擎」的相对改善：这回答的是「换成能选到的最好离线方案，比在线好多少」。
const relativeGain = Number.isFinite(onlineCer) && onlineCer > 0 && Number.isFinite(bestOfflineReport?.cer.max)
  ? (onlineCer - bestOfflineReport.cer.max) / onlineCer : null;
// 同时留一份「最优引擎按平均字错率」的相对改善，供报告交叉核对。
const relativeGainByMean = Number.isFinite(onlineCerMean) && onlineCerMean > 0 && Number.isFinite(bestOfflineReport?.cer.mean)
  ? (onlineCerMean - bestOfflineReport.cer.mean) / onlineCerMean : null;
const measuredEdgeErrors = [...localComparisons.filter(item => item.status === 'measured').flatMap(item => [item.inEdge.errorUs, item.outEdge.errorUs])].filter(Number.isFinite);
const edgeStats = errorStats(measuredEdgeErrors);
const aiEdgeErrors = [...aiComparisons.filter(item => item.status === 'measured').flatMap(item => [item.inEdge.errorUs, item.outEdge.errorUs])].filter(Number.isFinite);
const aiEdgeStats = errorStats(aiEdgeErrors);
const reviewRate = localComparisons.length ? localComparisons.filter(item => item.confidence === 'review').length / localComparisons.length : null;
// 本机边界全批耗时是「逐条 wallMs 求和」，不是取最大值；名字必须与口径一致。
// 缺任何一条就整项判缺测，不能把缺值静默当 0 求和——那会把耗时报小，看起来像更快。
const localWallMissing = localComparisons.filter(item => !Number.isFinite(item.wallMs)).map(item => item.sampleId ?? item.id);
const localWallTotal = localWallMissing.length
  ? null
  : localComparisons.reduce((sum, item) => sum + item.wallMs, 0);

const actuals = {
  'asr.cer.offlineMax': worstOfflineCer,
  'asr.cer.online': onlineCer,
  'asr.cer.relativeGainOverOnline': relativeGain,
  'asr.sentenceHeadTailMaeUs': maxOf(offlineReports.map(report => maxOf([report.sentenceHeadMaeUs, report.sentenceTailMaeUs]))),
  'asr.command.startHitRate': minOf(offlineReports.map(report => report.command.startHitRate)),
  'asr.command.endHitRate': minOf(offlineReports.map(report => report.command.endHitRate)),
  'asr.command.falsePositiveRate': maxOf(offlineReports.map(report => report.command.falsePositiveRate)),
  'asr.coldStartMsMax': maxOf(offlineReports.map(report => report.coldStartMsMax)),
  'asr.perClipWallMsMax': maxOf(offlineReports.map(report => report.perClipWallMsMax)),
  'asr.batchWallMsMax': maxOf(offlineReports.map(report => report.batchWallMs)),
  'asr.peakVramMbMax': maxOf(offlineReports.map(report => report.peakVramMbMax)),
  'asr.modelDiskMbMax': maxOf(offlineReports.map(report => report.modelDiskMbMax)),
  'localBoundary.edgeMaeUs': edgeStats.maeUs,
  'localBoundary.edgeP90Us': edgeStats.p90AbsUs,
  'localBoundary.wrongDirectCount': localAggregate.wrongDirectCount,
  'localBoundary.reviewRate': reviewRate,
  'localBoundary.relativeMaeVsAiUs': Number.isFinite(edgeStats.maeUs) && Number.isFinite(aiEdgeStats.maeUs) ? edgeStats.maeUs - aiEdgeStats.maeUs : null,
  'localBoundary.batchWallMsTotal': localWallTotal,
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
  // 文件名用真实引擎目录名（qwen3-asr / fireredasr2 / online-volc），肉眼一看就知道是哪个方案。
  const fileLabel = engine === 'online-volc' ? 'online-volc' : (engineNames[engine] ?? engine);
  for (const id of C_GROUP) {
    const view = hypothesisFor(engine)[id];
    const srt = srtForSample({
      sampleId: id, engine: fileLabel,
      words: view.words, text: view.text,
      wordTimestampsAvailable: view.wordTimestampsAvailable,
      reason: view.reason,
    });
    if (srt.content) {
      const target = assertWritable(path.join(SRT_DIR, `${fileLabel}-${id}.srt`));
      fs.writeFileSync(target, srt.content, 'utf8');
    }
    srtIndex.push({ ...srt, engineLabel: engineLabel(engine) });
  }
}

// ── 11. 报告 ───────────────────────────────────────────────────────────
const runLogLines = (generatedAt) => [`# 运行日志 · 工单 01 离线对照实验`, '', `生成时间：${generatedAt}`, '', '```', ...runLog, '```', ''].join('\n');

/** 比较两个 Windows 路径是否指向同一目录（大小写、分隔符、结尾斜杠都不影响）。 */
function sameDirectory(a, b) {
  if (!a || !b) return false;
  return path.resolve(a).replace(/[\\/]+$/u, '').toLowerCase()
    === path.resolve(b).replace(/[\\/]+$/u, '').toLowerCase();
}

const aiDataRootLines = aiDataRootInfo
  ? [
    `- 隔离数据根：\`${aiDataRootInfo.root}\`；AI 基线的每个子进程都**同时**设置 \`LIVE_MIXCUT_DATA_ROOT\` 与 \`CREATIVE_STUDIO_DATA_ROOT\` 指向这里，避免父环境变量把生产代码引回真实数据根`,
    `- 生产库快照：${aiDataRootInfo.snapshotMethod === 'vacuum_into'
      ? `对 \`${aiDataRootInfo.sourceDb}\` 执行 \`VACUUM INTO\` 得到一致快照（${formatMiB((aiDataRootInfo.snapshotBytes ?? 0) / (1024 * 1024))}），**未复制 \`-wal\`/\`-shm\`**`
      : `生产库不存在（\`${aiDataRootInfo.sourceDb}\`），未生成快照`}`,
    `- 数据根实际解析：${aiDataRootResolved
      ? `\`${aiDataRootResolved}\`（由生产 \`lib/data-root.ts\` 在隔离 env 下解析，${sameDirectory(aiDataRootResolved, aiDataRootInfo.root) ? '与隔离数据根一致' : '**与隔离数据根不一致，需要复核**'}）`
      : '未取到（视觉模型探测未返回 `resolvedDataRoot`）'}`,
  ]
  : ['- 隔离数据根：本次运行 `--skip-ai`，未创建隔离数据根'];

const environmentSection = [
  `- 平台：${manifest.environment.platform} / ${manifest.environment.arch}，CPU ${manifest.environment.cpuModel ?? '—'}（${manifest.environment.cpus} 线程），内存 ${manifest.environment.totalMemoryMiB} MiB`,
  `- Node：${manifest.environment.node}`,
  `- ffmpeg：${manifest.environment.ffmpeg}`,
  `- ffprobe：${manifest.environment.ffprobe}`,
  `- 离线解释器：\`${offlinePython}\``,
  `- 离线引擎目录映射：${Object.entries(engineNames).map(([key, value]) => `\`${key}\` → \`${value ?? '未发现'}\``).join('、')}`,
  ...engines.filter(engine => engine !== 'online-volc').map(engine => {
    const summary = engineReports[engine].engineSummary;
    return `- \`${engineNames[engine] ?? engine}\` 模型：${summary?.engineVersion ?? '未记录'}${summary?.alignerLabel ? `；对齐器 \`${summary.alignerLabel}\`` : ''}`;
  }),
  `- 离线结果来源：优先 \`outputs/verification/01-offline-benchmark/raw/offline/<engine>/<编号>.json\`，缺失时读共享目录 \`${SHARED_OFFLINE_DIR}/<engine>/\`（\`OFFLINE_BENCHMARK_SHARED_DIR\` 可覆盖）`,
  '- 离线约束：本轮只跑 0.6B 变体（1.7B 未测）；FireRedASR2 仅 AED 解码、不做标点恢复',
  `- 视觉模型（现行 AI 基线）：${aiModels.ok && aiModels.models?.length ? aiModels.models.map(model => `\`${model.id}\`/\`${model.model}\``).join('、') : `未配置（${aiModels.reason ?? '—'}）`}`,
  ...aiDataRootLines,
  '- 原片目录：全程只读；本实验未复制、移动、改名或写入任何原片',
  '- 计分口径：字错率 =（插入 + 删除 + 替换）÷ 参考字数；token = 汉字逐字、拉丁字母串与数字串各 1 个；归一化复用生产 `speechContent`',
  '- 数字口径：阿拉伯数字规范化数值；纯单字中文数字逐字映射（`一米五` = `1`+`5`），含量词单位的概数（`七八千`）保留字面；`千万别` 这类副词不算数字片段',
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

function ms(value) {
  return Number.isFinite(value) ? `${(value / 1000).toFixed(0)} ms` : '缺测';
}

function signedMs(value) {
  return Number.isFinite(value) ? `${value >= 0 ? '+' : ''}${(value / 1000).toFixed(0)} ms` : '缺测';
}

/** 三方案总表：一眼能横向比的都是这里。 */
function overviewTable() {
  const rows = [
    ['平均字错率（6 条正式口播）', ...engines.map(engine => (engineReports[engine].cer.mean == null ? '不适用' : formatRatio(engineReports[engine].cer.mean)))],
    ['最差单条字错率', ...engines.map(engine => (engineReports[engine].cer.max == null ? '不适用' : formatRatio(engineReports[engine].cer.max)))],
    ['总错误数 / 总参考字数', ...engines.map(engine => (engineReports[engine].cer.totalErrors == null ? '不适用' : `${engineReports[engine].cer.totalErrors} / ${engineReports[engine].cer.totalReference}`))],
    ['专词差错 / 应出现', ...engines.map(engine => `${engineReports[engine].domainMismatch} / ${engineReports[engine].domainExpected}`)],
    ['数字差错 / 应出现', ...engines.map(engine => `${engineReports[engine].digitMismatch} / ${engineReports[engine].digitExpected}`)],
    ['无正式口播样本误识别字数', ...engines.map(engine => `${engineReports[engine].spurious}`)],
    ['整句开口偏差 MAE', ...engines.map(engine => ms(engineReports[engine].sentenceHeadMaeUs))],
    ['整句说完偏差 MAE', ...engines.map(engine => ms(engineReports[engine].sentenceTailMaeUs))],
    ['开拍口令命中', ...engines.map(engine => `${engineReports[engine].command.startHitCount} / ${engineReports[engine].command.startCommandTruthCount}`)],
    ['停拍口令命中', ...engines.map(engine => `${engineReports[engine].command.endHitCount} / ${engineReports[engine].command.endCommandTruthCount}`)],
    ['无口令端误报', ...engines.map(engine => `${engineReports[engine].command.falsePositiveCount} / ${engineReports[engine].command.noCommandSideCount}`)],
    ['字级时间可用样本', ...engines.map(engine => `${engineReports[engine].wordTimestampSamples} / 24`)],
    ['冷启动（引擎级）', ...engines.map(engine => (engineReports[engine].engineSummary?.coldStartMs != null ? formatMs(engineReports[engine].engineSummary.coldStartMs) : ms(engineReports[engine].coldStartMsMax)))],
    ['单条最慢 / 最快', ...engines.map(engine => (Number.isFinite(engineReports[engine].perClipWallMsMax)
      ? `${formatMs(engineReports[engine].perClipWallMsMax)} / ${formatMs(engineReports[engine].perClipWallMsMin)}` : '缺测'))],
    ['全批耗时（24 条）', ...engines.map(engine => formatMs(engineReports[engine].batchWallMs))],
    ['RTF（实时率，越低越快）', ...engines.map(engine => (engineReports[engine].engineSummary?.rtf != null ? engineReports[engine].engineSummary.rtf.toFixed(3) : '未记录'))],
    ['显存峰值', ...engines.map(engine => (Number.isFinite(engineReports[engine].peakVramMbMax) ? formatMiB(engineReports[engine].peakVramMbMax) : '缺测（云端不自报）'))],
    ['模型硬盘占用', ...engines.map(engine => (Number.isFinite(engineReports[engine].modelDiskMbMax) ? formatMiB(engineReports[engine].modelDiskMbMax) : '不适用（云端）'))],
  ];
  return table(['指标', ...engines.map(engine => engineReports[engine].label)], rows);
}

/** 无正式口播素材上的自由转写：区分「确实有人声」与「几乎可以确定是凭空生成」。 */
function hallucinationTable() {
  const rows = [];
  const enginesByKey = Object.fromEntries(engines.map(engine => [engine, engineReports[engine]]));
  for (const engine of engines) {
    const report = engineReports[engine];
    const noisy = report.hallucinatedOnNoSpeech;
    rows.push([
      report.label,
      `${noisy.length} / 18`,
      noisy.length ? noisy.map(item => item.sampleId).join('、') : '无',
      `${report.spurious}`,
      noisy.slice(0, 3).map(item => `${item.sampleId}：「${item.text.slice(0, 24)}${item.text.length > 24 ? '…' : ''}」`).join('；') || '—',
      `${report.command.falsePositiveCount} / ${report.command.noCommandSideCount}`,
    ]);
  }
  // 只有某一家给出成句文本、其余两家都判无人声 → 幻觉嫌疑最高。
  const suspect = [];
  for (const engine of engines) {
    const others = engines.filter(item => item !== engine);
    const ids = enginesByKey[engine].hallucinatedOnNoSpeech
      .map(item => item.sampleId)
      .filter(id => others.every(other => !enginesByKey[other].hallucinatedOnNoSpeech.some(item => item.sampleId === id)));
    if (ids.length) suspect.push([engineReports[engine].label, ids.join('、')]);
  }
  return {
    table: table(['方案', '无正式口播样本中给出文本的条数', '涉及样本', '多出的总字数', '前 3 条转写片段', '无口令端误报'], rows),
    suspect: suspect.length
      ? table(['方案', '只有该方案给出成句文本的样本（其余方案判无人声）'], suspect)
      : '（没有「只有一家给出文本」的样本）',
  };
}

/** 插入字最多的样本：凭什么多出这些字，一眼能看见。 */
function insertionTable() {
  const rows = [];
  for (const engine of engines) {
    for (const item of engineReports[engine].perSample.filter(entry => entry.group === 'C' && entry.cer.insertions > 0)) {
      rows.push([engineReports[engine].label, item.sampleId, item.cer.insertions, `「${item.hypothesisText.slice(0, 40)}${item.hypothesisText.length > 40 ? '…' : ''}」`]);
    }
  }
  if (!rows.length) return '（三方案在 6 条口播上都几乎没有多出来的字）';
  return table(['方案', '编号', '插入字数', '识别原文'], rows.sort((left, right) => right[2] - left[2]));
}

/** 口令逐条：只列「有真值口令」或「出现误报」的样本。 */
function commandDetailTable() {
  const rows = [];
  for (const engine of engines) {
    const report = engineReports[engine];
    for (const item of report.perSample) {
      const start = item.commandScore.details[0];
      const end = item.commandScore.details[1];
      const interesting = start.outcome === 'hit' || start.outcome === 'miss' || start.outcome === 'false_positive'
        || end.outcome === 'hit' || end.outcome === 'miss' || end.outcome === 'false_positive';
      if (!interesting) continue;
      rows.push([
        report.label, item.sampleId,
        start.truthPointUs == null ? '无' : `${(start.truthPointUs / 1e6).toFixed(2)}s`,
        start.detectedPointUs == null ? '—' : `${(start.detectedPointUs / 1e6).toFixed(2)}s`,
        start.outcome,
        end.truthPointUs == null ? '无' : `${(end.truthPointUs / 1e6).toFixed(2)}s`,
        end.detectedPointUs == null ? '—' : `${(end.detectedPointUs / 1e6).toFixed(2)}s`,
        end.outcome,
      ]);
    }
  }
  if (!rows.length) return '（本次没有任何口令命中或误报）';
  return table(['方案', '编号', '开拍真值', '检出', '开拍结果', '停拍真值', '检出', '停拍结果'], rows);
}

function engineTableHtml(report) {
  const summary = report.engineSummary;
  return [
    `### ${report.label}`,
    '',
    summary
      ? `引擎版本：\`${summary.engineVersion ?? '未记录'}\`${summary.alignerLabel ? `；对齐器：\`${summary.alignerLabel}\`` : ''}\n冷启动口径：${summary.coldStartDefinition ?? '未记录'}`
      : '云端服务：不占用本机显存与磁盘，冷启动由服务端承担（本实验无法测量）。',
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
        ['整句开口偏差（有方向 / MAE）', report.sentenceHeadMaeUs == null ? '缺测' : `${signedMs(report.sentenceHeadSignedUs)} / ${ms(report.sentenceHeadMaeUs)}（${report.sentenceHeadCount} 条）`],
        ['整句说完偏差（有方向 / MAE）', report.sentenceTailMaeUs == null ? '缺测' : `${signedMs(report.sentenceTailSignedUs)} / ${ms(report.sentenceTailMaeUs)}（${report.sentenceTailCount} 条）`],
        ['开拍口令命中', `${report.command.startHitCount} / ${report.command.startCommandTruthCount}`],
        ['停拍口令命中', `${report.command.endHitCount} / ${report.command.endCommandTruthCount}`],
        ['无口令端误报', `${report.command.falsePositiveCount} / ${report.command.noCommandSideCount}`],
        ['字级时间可用样本数', `${report.wordTimestampSamples} / 24`],
        ['冷启动', Number.isFinite(report.engineSummary?.coldStartMs) ? formatMs(report.engineSummary.coldStartMs) : (Number.isFinite(report.coldStartMsMax) ? formatMs(report.coldStartMsMax) : '缺测')],
        ['单条最慢 / 最快', Number.isFinite(report.perClipWallMsMax) ? `${formatMs(report.perClipWallMsMax)} / ${formatMs(report.perClipWallMsMin)}` : '缺测'],
        ['全批合计', formatMs(report.batchWallMs)],
        ['RTF', Number.isFinite(report.engineSummary?.rtf) ? report.engineSummary.rtf.toFixed(3) : '未记录'],
        ['显存峰值', Number.isFinite(report.peakVramMbMax) ? formatMiB(report.peakVramMbMax) : '不适用（云端）'],
        ['模型硬盘占用', Number.isFinite(report.modelDiskMbMax) ? formatMiB(report.modelDiskMbMax) : '不适用（云端）'],
      ],
    ),
    '',
    '**逐条字错率（V01–V06）**',
    '',
    table(
      ['编号', '状态', '参考字数', '错/插/删/替', '字错率', '专词差错', '数字差错', '开拍', '停拍', '耗时', '字级时间'],
      report.perSample.filter(item => item.group === 'C').map(item => [
        item.sampleId, item.status, item.cer.referenceLength,
        item.cer.unavailable ? '—' : `${item.cer.errors}/${item.cer.insertions}/${item.cer.deletions}/${item.cer.substitutions}`,
        item.cer.applicable ? formatRatio(item.cer.rate) : (item.cer.unavailable ? '不适用（方案缺测）' : '不适用'),
        item.domain.mismatchCount, item.digits.mismatchCount,
        item.commandScore.details[0].outcome, item.commandScore.details[1].outcome,
        Number.isFinite(item.wallMs) ? formatMs(item.wallMs) : '—',
        item.wordTimestampsAvailable ? '有' : '无',
      ]),
    ),
    report.cer.mean == null ? '' : `转写对照（参考 = 计划台词）：${report.perSample.filter(item => item.group === 'C')
      .map(item => `\n- **${item.sampleId}**：${item.hypothesisText ? `「${item.hypothesisText}」` : '（空）'}`).join('')}`,
  ].join('\n');
}

/** 专词 / 数字差错明细：逐条列出到底错在哪个词、哪个数字。 */
function errorDetailTable() {
  const rows = [];
  for (const engine of engines) {
    const report = engineReports[engine];
    for (const item of report.digitDetail) {
      rows.push([report.label, item.sampleId, '数字', item.expected.join('、'), item.recognized.join('、') || '（无）']);
    }
    for (const item of report.domainDetail) {
      rows.push([report.label, item.sampleId, '专词', item.missing.join('、'), '（漏识别）']);
    }
  }
  if (!rows.length) return '（三方案在 6 条口播上都没有专词或数字差错）';
  return table(['方案', '编号', '类型', '应出现', '实际识别'], rows);
}

const hallucinationByEngine = hallucinationTable();

const asrSection = [
  '> 参考文本：草案模式下用**工单表列计划口播台词**（拍摄资料），不是剪辑师听写的实际原声。',
  '> 因此下面的字错率是「相对计划台词」的偏差，包含「实际拍摄改了词」与「计划台词本身不是逐字稿」两种噪声，只能看量级与相对排序。',
  '',
  '> **口令真值同样是构造性的**：草案的 `startCommand` / `endCommand` 直接取自**在线 ASR** 的检出结果，',
  '> 所以「在线开拍命中 10/10、停拍 7/7」证明的是标注来源，不是识别准确度。离线的 4/10、0/10 才是真实对照关系。',
  '> **整句头尾偏差对在线方案是构造性 0**：草案的整句头尾时间也取自在线 ASR 词级时间。',
  '',
  '> 方案不可用（缺测 / 引擎未跑 / 无人声）时，字错率记「不适用」而**不是 100%** —— 没有输出不等于全错。',
  '',
  '**三方案横向对照**',
  '',
  overviewTable(),
  '',
  '> RTF = 识别总耗时 ÷ 音频总秒数（并行子代理在 `_summary.json` 里给出，口径为「进程内首次加载只量一次，其后全部复用」）。',
  '> 在线方案的 RTF 未单独记录；它的 `wallMs` 含 16 kHz wav 抽取，不能直接与离线 RTF 比较。',
  '',
  '**离线 vs 在线的相对改善（两种口径，别只看一个数）**',
  '',
  table(
    ['口径', '在线', '离线最优', '相对改善'],
    [
      ['最差单条字错率', onlineCer == null ? '缺测' : formatRatio(onlineCer),
        bestOfflineReport?.cer.max == null ? '缺测' : `${formatRatio(bestOfflineReport.cer.max)}（${bestOfflineReport.label}）`,
        relativeGain == null ? '无法计算' : formatRatio(relativeGain)],
      ['平均字错率', onlineCerMean == null ? '缺测' : formatRatio(onlineCerMean),
        bestOfflineReport?.cer.mean == null ? '缺测' : `${formatRatio(bestOfflineReport.cer.mean)}（${bestOfflineReport.label}）`,
        relativeGainByMean == null ? '无法计算' : formatRatio(relativeGainByMean)],
      ['各离线引擎最差平均字错率', onlineCerMean == null ? '缺测' : formatRatio(onlineCerMean),
        worstOfflineCer == null ? '缺测' : formatRatio(worstOfflineCer),
        (Number.isFinite(onlineCerMean) && onlineCerMean > 0 && Number.isFinite(worstOfflineCer))
          ? formatRatio((onlineCerMean - worstOfflineCer) / onlineCerMean) : '无法计算'],
    ],
  ),
  '',
  `> 门槛 \`asr.cer.relativeGainOverOnline\` 用的是「最差单条字错率 + 离线最优引擎」这一行：${relativeGain == null ? '本次无法计算' : formatRatio(relativeGain)}。`,
  `> 注意「离线最优」是 **${bestOfflineReport?.label ?? '缺测'}**；换成另一个引擎结论会完全不同，选型时必须分开看。`,
  '',
  '**专词与数字差错明细**',
  '',
  errorDetailTable(),
  '',
  ...engines.map(engine => engineTableHtml(engineReports[engine])),
  '',
  '### 无正式口播素材上的自由转写与口令误报（本工单验收重点）',
  '',
  '18 条 A/B 组素材**没有对着镜头念的正式口播**，但不等于完全没有人声（现场对话、动作口气、环境音都在）。',
  '所以「给出文本」本身不必然错，但会带来两个真实风险：',
  '',
  '1. 若口播身份被误判，这些词级时间会被拿去定有效片段边界；',
  '2. 若文本恰好命中口令词表，就变成「无口令端误报」，直接破坏 ADR-0009 第 3 条的取段。',
  '',
  '下表把两件事分开看：给文本的条数 / 多出的字数，以及真正会伤到边界的误报数。',
  '',
  hallucinationByEngine.table,
  '',
  '**幻觉嫌疑最高的样本**（只有这一家给出成句文本，另两家都判无人声）',
  '',
  hallucinationByEngine.suspect,
  '',
  '**口令逐条对照（只列有真值或有误报的样本）**',
  '',
  commandDetailTable(),
  '',
  '> 读法：FireRed 的转写没有标点（AED-only，不做标点恢复），而生产口令判定要求「孤立成句且有词级时间」，',
  '> 因此即使它把「三二一走」听对了，也几乎无法被判成一条完整口令 —— 这是系统性漏检，不是随机误差。',
  '',
  '**口播样本上的插入字（凭空多出来的词）**',
  '',
  insertionTable(),
  '',
  '**字幕文件（V01–V06，可直接挂片核对嘴型）**',
  '',
  table(
    ['方案', '样本', '状态', '行数', '说明'],
    srtIndex.map(item => [item.engine, item.sampleId, item.status, item.cueCount, item.reason ?? '已生成']),
  ),
  '',
  '> 字幕一律用各方案**自己的字级时间**，不伪造均分时间轴。没有字级时间的方案或样本记',
  '> `missing_word_timestamps` 并写明原因；FireRedASR2 的 G01/G02/P08 因模型无文本输出而没有',
  '> 字级时间（这 3 条不在 V01–V06 范围，已在第 4 节缺测清单点名）。',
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
    `人工端点未定单列 **${localAggregate.undeterminedCount}** 条；本机边界计算耗时 **${localWallMissing.length ? `缺测（${localWallMissing.length} 条无 wallMs：${localWallMissing.join('、')}）` : formatMs(actuals['localBoundary.batchWallMsTotal'])}**（逐条 wallMs 求和；ffmpeg 抽帧统计已缓存，首次解码约 3.5 分钟）。`,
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
    `- 三方案平均字错率（6 条正式口播，参考 = 计划台词）：${engines.map(engine => `${engineReports[engine].label} **${engineReports[engine].cer.mean == null ? '不适用' : formatRatio(engineReports[engine].cer.mean)}**`).join(' · ')}。`,
    `- 相对在线改善：${relativeGain == null ? '无法计算（缺测）' : `${formatRatio(relativeGain)}（离线最优相对在线）`}。`,
    `- 口令（草案真值来自在线 ASR，在线的 100% 是构造性）：${engines.map(engine => `${engineReports[engine].label} 开拍 ${engineReports[engine].command.startHitCount}/${engineReports[engine].command.startCommandTruthCount}、停拍 ${engineReports[engine].command.endHitCount}/${engineReports[engine].command.endCommandTruthCount}、误报 ${engineReports[engine].command.falsePositiveCount}/${engineReports[engine].command.noCommandSideCount}`).join('；')}。`,
    `- 无正式口播素材上给出文本（自由转写）：${engines.map(engine => `${engineReports[engine].label} ${engineReports[engine].hallucinatedOnNoSpeech.length}/18 条、共 ${engineReports[engine].spurious} 字、口令误报 ${engineReports[engine].command.falsePositiveCount}`).join('；')}。`,
    `- 本机边界：${localAggregate.measuredCount === 0 ? '24 条全部给出绝对时间码，但人工端点未定，误差无法计算（不等于零误差）' : `平均绝对误差 ${formatSeconds(edgeStats.maeUs)}、P90 ${formatSeconds(edgeStats.p90AbsUs)}、错误直出 ${localAggregate.wrongDirectCount} 条、转交复核 ${localAggregate.reviewRequiredCount} 条`}。`,
    `- 本机置信度分级：高置信度直出 ${localComparisons.filter(item => item.confidence === 'high').length} 条、疑难需复核 ${localComparisons.filter(item => item.confidence === 'review').length} 条。`,
    `- 现行 AI 边界基线：${aiComparisons.length ? `${aiComparisons.length} 条有结果` : '缺测'}（人工端点未定，同样只能并排时间码）。`,
    `- 门槛：通过 ${evaluated.counts[VERDICT.PASS] ?? 0}、未通过 ${evaluated.counts[VERDICT.FAIL] ?? 0}、证据不足 ${evaluated.counts[VERDICT.INSUFFICIENT] ?? 0}、待定 ${evaluated.counts[VERDICT.PENDING] ?? 0}；机械状态 \`${evaluated.status}\`；解锁 07 = **${evaluated.unlock07 ? '是' : '否'}**。`,
    `- 缺测项：${missing.length} 条（详见第 4 节）。`,
  ].join('\n'),
  ENVIRONMENT: environmentSection,
  MANIFEST: manifestSection,
  MISSING: renderMissingTable(missing),
  ASR: asrSection,
  LOCAL_BOUNDARY: localSection,
  AI_BASELINE: aiSection,
  THRESHOLDS: [
    '**本轮离线引擎接入后，门槛的证据状态**',
    '',
    table(
      ['状态', '门槛数', '门槛'],
      [
        ['已取到实测值（只差冻结）', evaluated.results.filter(item => item.actual != null).length,
          evaluated.results.filter(item => item.actual != null).map(item => item.label).join('、') || '—'],
        ['仍然缺测（无法判定）', evaluated.results.filter(item => item.actual == null).length,
          evaluated.results.filter(item => item.actual == null).map(item => item.label).join('、') || '—'],
      ],
    ),
    '',
    `> 注意：「已取到实测值」**不等于**「通过」。${evaluated.results.length} 项门槛的 \`status\` 全是 \`pending\`，`,
    '> 所以机械判定一律是「待定」；表中的「参考判定」只是按预设值算给人看的，不构成上线依据。',
    '',
    '> **仍然只能判「证据不足」的三项**都与人工边界有关（逐端 MAE、P90、本机相对 AI 的 MAE 差）：',
    '> 草案标注没有逐端人工有效片段，`measuredCount = 0`，本机与现行 AI 的误差都无法计算。',
    '> 这三项必须等剪辑师看片标注并 `freeze.mjs --confirm-human` 冻结后才会变成可判定。',
    '',
    '> **所有「相对人工答案」的门槛**（字错率绝对值、整句头尾偏差、口令命中率、边界误差）在草案模式下',
    '> 即使有实测值也不能判通过：参考文本是计划台词、口令真值取自在线 ASR、整句头尾取自在线 ASR，',
    '> 都还不是人工冻结的答案。',
    '',
    renderThresholdTable(evaluated),
  ].join('\n'),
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
