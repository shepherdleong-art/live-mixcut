/**
 * 评分：把四组原始结果 + 冻结参考算成评分表，并逐条判定预登记判据。
 *
 * 口径纪律：
 *   - 所有时间用整数（µs / ms），误差用绝对值的均值；
 *   - 待人工（范围为空或边界未完成）的样本不参与 MAE，但计入 needsManual；
 *   - G10（人工废片）与 P07（用途与画面冲突）按工单单列，不混进用途计分；
 *   - 历史缓存不进任何四组统计（本次全部为真实调用）。
 *
 * 用法：node experiments/t03-dual-model-benchmark/score.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  FROZEN_DIR, GROUPS, SCORES_DIR, RAW_DIR, scoringPath,
} from './lib/paths.mjs';

const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  return file;
};

const human = read(path.join(FROZEN_DIR, 'human-annotations.json'));
const references = read(path.join(FROZEN_DIR, 'references.frozen.json'));
const acceptance = read(path.join(FROZEN_DIR, 'selling-point-acceptance.json'));
const preRegistration = read(path.join(FROZEN_DIR, 'pre-registration.json'));
const frozenPoints = read(path.join(FROZEN_DIR, 'detail-pages.json'));

const humanById = new Map(human.items.map(item => [item.id, item]));
const referenceById = new Map(references.items.map(item => [item.id, item]));
const acceptanceByOrdinal = new Map(acceptance.items.map(item => [item.ordinal, item]));

/** 组内样本结果按样本 id 合并（主跑 + 多次重试）。
 *
 * 合并规则（避免把「缓存命中、0 次请求」的重试当成真实测量）：
 *   - 观察结果取**最近一次真正拿到观察**的记录；
 *   - 请求与计时取**最近一次真正发出请求**的记录（重试若整条命中缓存，requests 为空，不能覆盖）；
 *   - 失败信息保留最近一次非空记录。
 */
function loadGroupSamples(groupId) {
  const main = read(path.join(RAW_DIR, `${groupId}.json`));
  const merged = new Map(main.samples.map(sample => [sample.sampleId, { ...sample, fromRetry: false }]));
  const retryFiles = [];
  for (const file of fs.readdirSync(RAW_DIR)) {
    const match = new RegExp(`^${groupId}\\.(retry\\d+)\\.json$`, 'u').exec(file);
    if (!match) continue;
    const retry = read(path.join(RAW_DIR, file));
    retryFiles.push({ file, batchWaitMs: retry.batchWaitMs, model: retry.resolvedModel, samples: retry.samples.length });
    for (const sample of retry.samples) {
      const previous = merged.get(sample.sampleId);
      const next = { ...(previous ?? {}), ...sample, fromRetry: true, retryFile: file };
      if (previous) {
        if (!sample.observation && previous.observation) next.observation = previous.observation;
        if (!(sample.requests?.length) && previous.requests?.length) {
          next.requests = previous.requests;
          next.requestCount = previous.requestCount;
          next.timing = previous.timing;
          next.failures = previous.failures;
        }
        if (!sample.observation && !previous.observation) next.observation = null;
        if (!sample.failures?.length && previous.failures?.length && sample.requests?.length) next.failures = sample.failures;
      }
      merged.set(sample.sampleId, next);
    }
  }
  return { main, samples: [...merged.values()], retryFiles };
}

function folderList(value) {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function scoreSample(sample) {
  const reference = referenceById.get(sample.sampleId) ?? {};
  const manual = humanById.get(sample.sampleId) ?? { inUs: null, outUs: null, undetermined: true, reason: 'missing' };
  const observation = sample.observation;
  const boundary = sample.automaticBoundary ?? observation?.boundary ?? null;
  const boundaryStatus = boundary?.status ?? null;

  // 口播身份：参考是「有/无口播」，检测取工作台的 voiceType（'yes' | 'no' | 'unknown'）。
  const speechExpected = reference.speechExpected ?? null;
  const detectedVoice = sample.voiceType === 'yes' || sample.voiceType === 'no' ? sample.voiceType : 'unknown';
  const speechVerdict = speechExpected === null ? 'no_reference'
    : detectedVoice === 'unknown' ? 'unknown' : detectedVoice === speechExpected ? 'match' : 'mismatch';

  // 用途：参考 = 冻结 folder（14 条）或执行者恢复的允许集合（G01–G09）。
  const expectedFolders = [...folderList(reference.folderExpectedFrozen), ...folderList(reference.folderExpectedRecovered)];
  const detectedFolders = folderList(sample.folders);
  let usageVerdict = 'not_scored';
  if (reference.folderScored && !reference.folderExcludedReason) {
    if (!detectedFolders.length) usageVerdict = 'missed';
    else usageVerdict = detectedFolders.some(folder => expectedFolders.includes(folder)) ? 'hit' : 'mismatch';
  } else if (reference.folderExcludedReason) {
    const hit = detectedFolders.some(folder => expectedFolders.includes(folder));
    usageVerdict = hit ? 'single_listed_hit' : 'single_listed_other';
  }

  // 有效片段：只有人工端点存在且自动范围可算时参与 MAE。
  const manualIn = manual.undetermined ? null : manual.inUs;
  const manualOut = manual.undetermined ? null : manual.outUs;
  const autoIn = observation?.usableInUs ?? null;
  const autoOut = observation?.usableOutUs ?? null;
  const hasRange = autoIn !== null && autoOut !== null && autoOut > autoIn;
  const countedInMae = manualIn !== null && manualOut !== null && hasRange;
  const inErrorUs = countedInMae ? autoIn - manualIn : null;
  const outErrorUs = countedInMae ? autoOut - manualOut : null;
  // 边界状态 'automatic' 表示自动范围已算完（可交付）；只有 incomplete / 待确认才算转人工。
  const boundaryComplete = boundaryStatus === null || boundaryStatus === 'automatic' || boundaryStatus === 'complete';
  const needsHuman = !hasRange || !boundaryComplete;

  // G10 废片拦截：不得输出包含中间废片的连续可交付范围。
  let waste = null;
  if (manual.undetermined) {
    const intercepted = !hasRange || boundaryStatus === 'incomplete';
    waste = { manualUnusable: true, hasRange, boundaryStatus, intercepted,
      reason: intercepted ? '未产生可交付连续范围或明确转人工' : '仍输出了连续可交付范围，未拦截' };
  }

  return {
    sampleId: sample.sampleId,
    logicalCode: sample.logicalCode,
    fromRetry: sample.fromRetry === true,
    observationPresent: Boolean(observation),
    speech: { reference: speechExpected, detected: detectedVoice, voiceType: sample.voiceType, verdict: speechVerdict,
      asrStatus: sample.speech?.status ?? null },
    usage: { scored: Boolean(reference.folderScored && !reference.folderExcludedReason),
      expected: expectedFolders, detected: detectedFolders, verdict: usageVerdict,
      excludedReason: reference.folderExcludedReason ?? null },
    range: {
      manualInUs: manualIn, manualOutUs: manualOut, autoInUs: autoIn, autoOutUs: autoOut,
      inErrorUs, outErrorUs,
      inAbsUs: inErrorUs === null ? null : Math.abs(inErrorUs),
      outAbsUs: outErrorUs === null ? null : Math.abs(outErrorUs),
      boundaryStatus, countedInMae, needsHuman,
      undeterminedReason: manual.undetermined ? (manual.reason || '人工标废') : null,
    },
    waste,
    timing: sample.timing,
    requests: { count: sample.requestCount, stages: sample.requests.map(entry => entry.httpStatus),
      responseModels: [...new Set(sample.requests.map(entry => entry.responseModel).filter(Boolean))] },
    failures: sample.failures,
  };
}

function mean(values) {
  const list = values.filter(value => Number.isFinite(value));
  if (!list.length) return null;
  return Math.round(list.reduce((sum, value) => sum + value, 0) / list.length);
}

function percentile(values, p) {
  const list = values.filter(value => Number.isFinite(value)).sort((a, b) => a - b);
  if (!list.length) return null;
  const index = Math.min(list.length - 1, Math.max(0, Math.ceil((p / 100) * list.length) - 1));
  return list[index];
}

function scoreSellingPoints(groupId, codeToSample) {
  const file = path.join(RAW_DIR, `comparison-${groupId}.json`);
  if (!fs.existsSync(file)) return { available: false, reason: '尚未运行卖点对照' };
  const comparison = read(file);
  if (comparison.error) return { available: false, reason: '素材分析未完成，卖点对照缺测', error: comparison.error };
  const pointsById = new Map(comparison.points.map(point => [point.id, point]));
  const codeBySample = new Map([...codeToSample.entries()].map(([code, sampleId]) => [sampleId, code]));
  const sampleByCode = new Map([...codeToSample.entries()]);
  const rows = [];
  for (const match of comparison.matches) {
    const point = pointsById.get(match.pointId);
    if (!point) continue;
    const rule = acceptanceByOrdinal.get(point.ordinal) ?? { acceptableSampleIds: [], reshootNeeded: true };
    const acceptableCodes = rule.acceptableSampleIds.map(id => codeBySample.get(id)).filter(Boolean);
    const returned = match.materialCodes ?? [];
    const acceptableSet = new Set(acceptableCodes);
    const inAcceptable = returned.filter(code => acceptableSet.has(code));
    const outside = returned.filter(code => !acceptableSet.has(code));
    let verdict;
    if (acceptableCodes.length === 0) verdict = returned.length ? 'false_positive' : 'no_footage_expects_none';
    else if (!returned.length) verdict = 'missed';
    else if (outside.length === 0) verdict = 'correct';
    else if (inAcceptable.length === 0) verdict = 'mismatched';
    else verdict = 'partially_correct';
    rows.push({
      ordinal: point.ordinal, title: point.title, acceptableSamples: rule.acceptableSampleIds,
      acceptableCodes, returnedCodes: returned, returnedSamples: returned.map(code => sampleByCode.get(code) ?? code),
      reshootNeeded: rule.reshootNeeded, verdict,
    });
  }
  for (const rule of acceptance.items) {
    if (!rows.some(row => row.ordinal === rule.ordinal)) {
      rows.push({ ordinal: rule.ordinal, title: rule.title, acceptableSamples: rule.acceptableSampleIds,
        acceptableCodes: rule.acceptableSampleIds.map(id => codeBySample.get(id)).filter(Boolean), returnedCodes: [],
        returnedSamples: [], reshootNeeded: rule.reshootNeeded, verdict: rule.acceptableSampleIds.length ? 'missed' : 'no_footage_expects_none' });
    }
  }
  const counts = rows.reduce((acc, row) => { acc[row.verdict] = (acc[row.verdict] ?? 0) + 1; return acc; }, {});
  return {
    available: true, cached: comparison.cached, ms: comparison.ms, textModel: comparison.textModel,
    libraryId: comparison.libraryId, libraryRevision: comparison.libraryRevision, error: comparison.error,
    counts: {
      correct: counts.correct ?? 0,
      partiallyCorrect: counts.partially_correct ?? 0,
      mismatched: counts.mismatched ?? 0,
      missed: counts.missed ?? 0,
      falsePositive: counts.false_positive ?? 0,
      pointsWithFootage: rows.filter(row => row.acceptableCodes.length).length,
      pointsWithoutFootage: rows.filter(row => !row.acceptableCodes.length).length,
    },
    falsePositiveReshootItems: rows.filter(row => row.verdict === 'false_positive').map(row => row.ordinal),
    rows,
  };
}

const groupResults = {};
for (const group of GROUPS) {
  const rawFile = path.join(RAW_DIR, `${group.id}.json`);
  if (!fs.existsSync(rawFile)) {
    groupResults[group.id] = { available: false, reason: '尚未运行' };
    continue;
  }
  const { main, samples, retryFiles } = loadGroupSamples(group.id);
  const codeToSample = new Map(main.samples.map(sample => [sample.logicalCode, sample.sampleId]));
  const scored = samples.map(sample => scoreSample(sample));
  const measured = scored.filter(sample => sample.range.countedInMae);
  const inAbs = measured.map(sample => sample.range.inAbsUs);
  const outAbs = measured.map(sample => sample.range.outAbsUs);
  const combined = measured.map(sample => (sample.range.inAbsUs + sample.range.outAbsUs) / 2);
  const usageScored = scored.filter(sample => sample.usage.scored && sample.observationPresent);
  const speechScored = scored.filter(sample => sample.speech.reference !== null && sample.observationPresent);
  const perSampleRequests = scored.reduce((sum, sample) => sum + sample.requests.count, 0);
  const aggregatesObserved = scored.filter(sample => sample.observationPresent).length;
  const totalModelRequestsMain = main.callCount.model;
  const totalModelRequestsRetry = retryFiles.length
    ? retryFiles.reduce((sum, file) => sum + (read(path.join(RAW_DIR, file.file)).callCount?.model ?? 0), 0)
    : 0;
  groupResults[group.id] = {
    available: true,
    group: { ...group, projectId: main.group.projectId, batchId: main.group.batchId },
    resolvedModel: main.resolvedModel,
    responseModels: [...new Set([...main.responseModels, ...retryFiles.flatMap(file => read(path.join(RAW_DIR, file.file)).responseModels ?? [])])],
    promptVersion: main.run?.promptVersion ?? null,
    runState: main.run?.state ?? null,
    batchWaitMs: main.batchWaitMs,
    retryFiles,
    retryExtraMs: retryFiles.reduce((sum, file) => sum + file.batchWaitMs, 0),
    samples: scored,
    aggregates: {
      sampleCount: scored.length,
      observed: scored.filter(sample => sample.observationPresent).length,
      measured: measured.length,
      undetermined: scored.filter(sample => sample.range.undeterminedReason).map(sample => sample.sampleId),
      needsManual: scored.filter(sample => sample.range.needsHuman).map(sample => sample.sampleId),
      inMaeUs: mean(inAbs),
      outMaeUs: mean(outAbs),
      combinedMaeUs: mean(combined),
      combinedP90Us: percentile(combined, 90),
      maxAbsUs: combined.length ? Math.max(...combined) : null,
      firstRoundOnlyCount: scored.filter(sample => sample.requests.count === 1).length,
      withFollowUpCount: scored.filter(sample => sample.requests.count > 1).length,
      requestCountTotal: scored.reduce((sum, sample) => sum + sample.requests.count, 0),
      failedSamples: scored.filter(sample => sample.failures.length).map(sample => sample.sampleId),
      retriedSamples: scored.filter(sample => sample.fromRetry).map(sample => sample.sampleId),
      localPrepMsSum: scored.reduce((sum, sample) => sum + (sample.timing?.localPrepMs ?? 0), 0),
      firstRoundMsSum: scored.reduce((sum, sample) => sum + (sample.timing?.firstRoundMs ?? 0), 0),
      followUpMsSum: scored.reduce((sum, sample) => sum + (sample.timing?.followUpMs ?? 0), 0),
      usage: {
        scored: usageScored.length,
        hit: usageScored.filter(sample => sample.usage.verdict === 'hit').length,
        missed: usageScored.filter(sample => sample.usage.verdict === 'missed').length,
        mismatch: usageScored.filter(sample => sample.usage.verdict === 'mismatch').length,
        singleListed: scored.filter(sample => sample.usage.verdict.startsWith('single_listed')).map(sample => ({ sampleId: sample.sampleId, verdict: sample.usage.verdict })),
      },
      speech: {
        scored: speechScored.length,
        match: speechScored.filter(sample => sample.speech.verdict === 'match').length,
        mismatch: speechScored.filter(sample => sample.speech.verdict === 'mismatch').length,
        unknown: speechScored.filter(sample => sample.speech.verdict === 'unknown').length,
      },
      g10: scored.find(sample => sample.sampleId === 'G10')?.waste ?? null,
      callCount: {
        firstRound: aggregatesObserved,
        followUp: Math.max(0, perSampleRequests - aggregatesObserved),
        retry: totalModelRequestsRetry,
        total: totalModelRequestsMain + totalModelRequestsRetry,
        perSampleTotal: perSampleRequests,
      },
      sellingPoints: scoreSellingPoints(group.id, codeToSample),
    },
  };
  write(scoringPath(group.id), { schema: 't03-dual-model-benchmark/1', generatedAt: new Date().toISOString(),
    groupId: group.id, frozen: { humanAnnotations: human.annotationsSha256, references: references.provenance,
      sellingPoints: frozenPoints.sellingPoints.canonicalSha256, acceptance: acceptance.schema },
    ...groupResults[group.id] });
}

/** 判据判定：只读上一轮算出的聚合值。 */
function pairedMae(candidate, reference) {
  const byId = new Map(reference.samples.filter(sample => sample.range.countedInMae).map(sample => [sample.sampleId, sample.range]));
  const shared = candidate.samples.filter(sample => sample.range.countedInMae && byId.has(sample.sampleId));
  const error = range => (range.inAbsUs + range.outAbsUs) / 2;
  return { value: mean(shared.map(sample => error(sample.range))),
    threshold: mean(shared.map(sample => error(byId.get(sample.sampleId)))), sampleCount: shared.length };
}

function sellingWrong(selling) {
  return selling?.available ? selling.counts.mismatched + selling.counts.missed : null;
}

function delta(candidate, reference) {
  const a = groupResults[candidate]?.aggregates;
  const b = groupResults[reference]?.aggregates;
  if (!a || !b) return null;
  const mae = pairedMae(groupResults[candidate], groupResults[reference]);
  return {
    usageHit: a.usage.hit - b.usage.hit,
    speechMatch: a.speech.match - b.speech.match,
    sellingCorrect: a.sellingPoints.available && b.sellingPoints.available
      ? a.sellingPoints.counts.correct - b.sellingPoints.counts.correct : null,
    sellingWrong: a.sellingPoints.available && b.sellingPoints.available ? sellingWrong(a.sellingPoints) - sellingWrong(b.sellingPoints) : null,
    needsManual: a.needsManual.length - b.needsManual.length,
    combinedMaeUs: mae.value !== null && mae.threshold !== null ? mae.value - mae.threshold : null,
    batchWaitMs: groupResults[candidate].batchWaitMs - groupResults[reference].batchWaitMs,
  };
}

const criteriaVerdicts = preRegistration.criteria.map(criterion => {
  const perCandidate = {};
  for (const groupId of criterion.appliesTo) {
    const current = groupResults[groupId];
    if (!current?.available) { perCandidate[groupId] = { verdict: 'not_run' }; continue; }
    const aggregates = current.aggregates;
    function compare(referenceGroupId) {
      const referenceAggregates = referenceGroupId ? groupResults[referenceGroupId]?.aggregates : null;
      let value = null;
      let threshold = null;
      switch (criterion.id) {
        case 'usage_not_worse': value = aggregates.usage.hit; threshold = referenceAggregates?.usage.hit ?? null; break;
        case 'speech_not_worse': value = aggregates.speech.match; threshold = referenceAggregates?.speech.match ?? null; break;
        case 'selling_correct_not_worse': value = aggregates.sellingPoints.counts?.correct ?? null; threshold = referenceAggregates?.sellingPoints.counts?.correct ?? null; break;
        case 'selling_wrong_not_worse': value = sellingWrong(aggregates.sellingPoints); threshold = sellingWrong(referenceAggregates?.sellingPoints); break;
        case 'needs_manual_not_worse': value = aggregates.needsManual.length; threshold = referenceAggregates?.needsManual.length ?? null; break;
        case 'endpoint_mae_not_worse':
          if (referenceAggregates) ({ value, threshold } = pairedMae(current, groupResults[referenceGroupId]));
          break;
        case 'g10_intercepted': value = aggregates.g10?.intercepted ?? null; threshold = true; break;
        case 'no_unhandled_parse_failures': value = aggregates.failedSamples.length; threshold = 0; break;
        case 'batch_wait_significant_drop': value = groupResults[groupId]?.batchWaitMs ?? null;
          threshold = referenceGroupId && groupResults[referenceGroupId]?.batchWaitMs
            ? Math.round(groupResults[referenceGroupId].batchWaitMs * 0.85) : null; break;
        case 'call_count_drop': value = aggregates.callCount.total; threshold = referenceAggregates?.callCount.total ?? null; break;
        default: break;
      }
      let verdict = 'pending';
      if (value === null || threshold === null) verdict = 'not_measurable';
      else if (criterion.operator === '>=') verdict = value >= threshold ? 'met' : 'not_met';
      else if (criterion.operator === '<=') verdict = value <= threshold ? 'met' : 'not_met';
      else if (criterion.operator === '<') verdict = value < threshold ? 'met' : 'not_met';
      else if (criterion.operator === '==') verdict = value === threshold ? 'met' : 'not_met';
      if (criterion.id === 'batch_wait_significant_drop' && referenceGroupId && groupResults[referenceGroupId]?.batchWaitMs) {
        const saved = groupResults[referenceGroupId].batchWaitMs - (groupResults[groupId]?.batchWaitMs ?? 0);
        return { value, threshold, verdict: verdict === 'met' && saved < 20000 ? 'not_met' : verdict, savedMs: saved };
      }
      return { value, threshold, verdict,
        reference: referenceGroupId, delta: referenceGroupId ? delta(groupId, referenceGroupId) : null };
    }
    const sameModel = groupId.replace(/-grid$/, '-individual');
    const refs = [...new Set((criterion.references ?? []).map(ref => ref === 'currentDefault' ? 'luna-individual' : sameModel))];
    const evaluated = (refs.length ? refs : [null]).map(compare);
    const worst = evaluated.find(item => item.verdict === 'not_met') ?? evaluated.find(item => item.verdict === 'not_measurable') ?? evaluated[0];
    perCandidate[groupId] = evaluated.length === 1 ? worst : { ...worst, comparisons: evaluated };
  }
  return { ...criterion, evaluated: perCandidate };
});

const combined = {
  schema: 't03-dual-model-benchmark-summary/1',
  generatedAt: new Date().toISOString(),
  frozen: {
    preRegistration: read(path.join(FROZEN_DIR, 'pre-registration.json')).frozenAt,
    humanAnnotations: human.annotationsSha256,
    sellingPoints: frozenPoints.sellingPoints.canonicalSha256,
  },
  groups: Object.fromEntries(Object.entries(groupResults).map(([id, result]) => [id, result.available ? {
    model: result.resolvedModel, responseModels: result.responseModels, promptVersion: result.promptVersion,
    runState: result.runState, batchWaitMs: result.batchWaitMs, retryFiles: result.retryFiles,
    aggregates: result.aggregates,
    // 报告需要逐条缺测/失败清单，这里带一份精简的逐条表。
    samples: result.samples.map(sample => ({
      sampleId: sample.sampleId, logicalCode: sample.logicalCode, fromRetry: sample.fromRetry,
      observationPresent: sample.observationPresent, failures: sample.failures,
      usageVerdict: sample.usage.verdict, speechVerdict: sample.speech.verdict,
      countedInMae: sample.range.countedInMae, needsHuman: sample.range.needsHuman,
      boundaryStatus: sample.range.boundaryStatus,
    })),
  } : result])),
  criteria: criteriaVerdicts,
};
write(path.join(SCORES_DIR, 'scoring-all.json'), combined);
write(path.join(SCORES_DIR, 'criteria-verdicts.json'), { schema: 't03-criteria-verdicts/1',
  generatedAt: combined.generatedAt, criteria: criteriaVerdicts });

console.log(JSON.stringify({
  ok: true,
  groups: Object.fromEntries(Object.entries(groupResults).map(([id, result]) => [id, result.available ? {
    batchWaitMs: result.batchWaitMs, model: result.resolvedModel?.model,
    measured: result.aggregates.measured, needsManual: result.aggregates.needsManual.length,
    inMaeUs: result.aggregates.inMaeUs, outMaeUs: result.aggregates.outMaeUs, combinedMaeUs: result.aggregates.combinedMaeUs,
    usage: result.aggregates.usage, speech: result.aggregates.speech, g10: result.aggregates.g10?.intercepted,
    calls: result.aggregates.callCount.total, selling: result.aggregates.sellingPoints?.counts ?? null,
  } : { reason: result.reason }])),
  criteria: criteriaVerdicts.map(criterion => ({ id: criterion.id,
    verdicts: Object.fromEntries(Object.entries(criterion.evaluated).map(([groupId, value]) => [groupId, value.verdict])) })),
}, null, 2));
