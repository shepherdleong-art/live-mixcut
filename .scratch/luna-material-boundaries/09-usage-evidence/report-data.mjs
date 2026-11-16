import fs from 'node:fs';

const root = '.scratch/luna-material-boundaries/09-usage-evidence';
const main = JSON.parse(fs.readFileSync(`${root}/run-main/results.json`, 'utf8'));
const repeat = JSON.parse(fs.readFileSync(`${root}/run-repeat/results.json`, 'utf8'));
const references = JSON.parse(fs.readFileSync(`${root}/references.frozen.json`, 'utf8'));
const stability = JSON.parse(fs.readFileSync(`${root}/stability.json`, 'utf8'));
const audit = JSON.parse(fs.readFileSync(`${root}/audit.json`, 'utf8'));

const ref = sampleId => references.samples[sampleId];
const label = (sample, key) => ref(sample)[key]?.decision ?? '—';
const result = (sample, arm, key) => sample.arms[arm].labels[key]?.kind ?? 'call_failed';
const folders = (sample, arm) => (sample.arms[arm].folders ?? []).join('、') || '（空）';

const lines = [];
lines.push('### 逐样本表（主次两轮；本表由结果 JSON 生成）');
lines.push('');
lines.push('| 样本 | 代码 | 参考 H/P/M | 仅观察 folders | 观察＋ASR folders | H 结果 | P 结果 | M 结果 |');
lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
for (const sample of main.samples) {
  lines.push(`| ${sample.sampleId} | ${sample.code ?? '—'} | ${label(sample.sampleId, 'hook_opening')}/${label(sample.sampleId, 'pain_opening')}/${label(sample.sampleId, 'promo_ending')} | ${folders(sample, 'visual')} | ${folders(sample, 'visual_asr')} | ${result(sample, 'visual', 'hook_opening')} → ${result(sample, 'visual_asr', 'hook_opening')} | ${result(sample, 'visual', 'pain_opening')} → ${result(sample, 'visual_asr', 'pain_opening')} | ${result(sample, 'visual', 'promo_ending')} → ${result(sample, 'visual_asr', 'promo_ending')} |`);
}

lines.push('');
lines.push('### 错误表');
lines.push('');
lines.push('| 类型 | 样本 | 参考 | 仅观察 | 观察＋ASR | 证据/说明 |');
lines.push('| --- | --- | --- | --- | --- | --- |');
for (const sample of main.samples) {
  const reference = ref(sample.sampleId);
  for (const [folder, key] of [['hook_opening', 'hook_opening'], ['pain_opening', 'pain_opening'], ['promo_ending', 'promo_ending']]) {
    const visualKind = result(sample, 'visual', key);
    const asrKind = result(sample, 'visual_asr', key);
    if (!['miss', 'false_positive', 'unchanged_miss', 'unchanged_false_positive', 'lost_correct'].includes(asrKind)) continue;
    const decision = reference[key].decision ?? '—';
    lines.push(`| ${folder} | ${sample.sampleId} | ${decision} | ${visualKind} | ${asrKind} | ${reference[key].evidence.replaceAll('|', '／')} |`);
  }
}

lines.push('');
lines.push('### 人工用途参考');
lines.push('');
lines.push('| 样本 | 人工 folders | 仅观察 | 观察＋ASR | 说明 |');
lines.push('| --- | --- | --- | --- | --- |');
for (const sample of main.samples.filter(sample => sample.referenceKind === 'human_manual')) {
  lines.push(`| ${sample.sampleId} | ${sample.manual?.folders ?? '—'} | ${folders(sample, 'visual')} | ${folders(sample, 'visual_asr')} | ${sample.arms.visual.humanFolderExpectation ? `期望 ${sample.arms.visual.humanFolderExpectation.expected.join('、')}；V 命中 ${sample.arms.visual.humanFolderExpectation.matched.length}，A 命中 ${sample.arms.visual_asr.humanFolderExpectation.matched.length}` : '人工 hook 正例；两臂均未命中'} |`);
}

lines.push('');
lines.push('### 合成促销语境探针');
lines.push('');
lines.push('| 编号 | 文本 | 期望促销 | 主轮 predicted folders | 促销结果 | 说明 |');
lines.push('| --- | --- | --- | --- | --- | --- |');
for (const probe of main.syntheticPromoProbes.results) {
  lines.push(`| ${probe.id} | ${probe.text} | ${probe.expectedPromo ?? '不判定'} | ${probe.folders.join('、') || '（空）'} | ${probe.promoScore.kind} | ${probe.note} |`);
}

lines.push('');
lines.push('### 输入与稳定性数字');
lines.push('');
lines.push('| 项目 | 数值 |');
lines.push('| --- | --- |');
lines.push(`| 当前画面归类 folders/2 | ${audit.classifications.currentVisionFolders2} 条（assigned ${audit.classifications.bySourceMethodStatus['vision/folders/2/assigned'] ?? 0}） |`);
lines.push(`| 全部画面归类 | ${audit.classifications.allVision} 条；其中文件名含计划台词 ${audit.classifications.allVisionWithPlannedLineInFilename} 条 |`);
lines.push(`| 缓存观察补归类 | ${audit.classifications.cachedObservation} 条；真实 ASR ${audit.classifications.cachedObservationWithTranscribedSpeech} 条，无语音 ${audit.classifications.cachedObservationWithNoSpeech} 条 |`);
lines.push(`| 缓存观察 assigned 且有 ASR | ${audit.classifications.cachedObservationAssignedWithTranscribedSpeech} 条 |`);
lines.push(`| 人工 folder sets | ${audit.manualFolderSets.count} 条；其中可与缓存观察比较 4 条 |`);
lines.push(`| 两轮完整 folder set 一致 | ${stability.exactFolderSetAgreement.same}/${stability.exactFolderSetAgreement.total} |`);
lines.push(`| hook/pain/promo 两轮标签一致 | ${stability.labelStability.hook_opening.same}/44、${stability.labelStability.pain_opening.same}/44、${stability.labelStability.promo_ending.same}/44 |`);
lines.push(`| 实际请求 temperature | ${stability.actualProviderTemperature.main.actualProviderRequests?.join('、') ?? '1'}（适配器请求 0.1，Luna 被强制 1） |`);

const noSpeechSamples = main.samples.filter(sample => !sample.actualCleanedText);
const controlChanges = noSpeechSamples.map(sample => ({
  sampleId: sample.sampleId,
  visual: sample.arms.visual.folders,
  asr: sample.arms.visual_asr.folders,
  same: [...sample.arms.visual.folders].sort().join('|') === [...sample.arms.visual_asr.folders].sort().join('|'),
})).filter(row => !row.same);
lines.push(`| 无 ASR 的“同输入”对照 | ${noSpeechSamples.length - controlChanges.length}/${noSpeechSamples.length} 完全同集；变化：${controlChanges.map(row => row.sampleId).join('、') || '无'} |`);

const statusCounts = {};
for (const sample of main.samples) {
  for (const arm of ['visual', 'visual_asr']) {
    const status = sample.arms[arm].status;
    statusCounts[status] = (statusCounts[status] ?? 0) + 1;
  }
}
lines.push(`| 输出状态 | ${Object.entries(statusCounts).map(([key, value]) => `${key} ${value}`).join('；')} |`);

const aggregateRows = [];
for (const arm of ['visual', 'visual_asr']) {
  for (const folder of ['hook_opening', 'pain_opening', 'promo_ending']) {
    const value = main.aggregates[arm][folder];
    aggregateRows.push(`| ${arm} | ${folder} | ${value.positives} | ${value.hits}/${value.positives} | ${value.falsePositives}/${value.negatives} | ${value.recall === null ? '不计算' : value.recall.toFixed(3)} | ${value.falsePositiveRate === null ? '不计算' : value.falsePositiveRate.toFixed(3)} |`);
  }
}
lines.push('');
lines.push('### 聚合');
lines.push('');
lines.push('| 条件 | 标签 | 正例数 | 命中 | 误报/负例 | 召回 | 误报率 |');
lines.push('| --- | --- | --- | --- | --- | --- | --- |');
lines.push(...aggregateRows);

fs.writeFileSync(`${root}/report-data.md`, `${lines.join('\n')}\n`);
console.log(lines.join('\n'));
