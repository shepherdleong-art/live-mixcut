/**
 * 生成中文报告的**数据部分**（表格 + 判据逐条结论），写进
 * docs/verification/t03-dual-model-benchmark/report.md 的表格区。
 *
 * 手写分析文字放在 report-notes.md（人工维护），本脚本把两者合成最终报告：
 *   表格区由脚本生成（可复跑），结论区从 report-notes.md 原样拼接。
 *
 * 用法：node experiments/t03-dual-model-benchmark/report.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { DOCS_DIR, FROZEN_DIR, GROUPS, OUTPUT_DIR } from './lib/paths.mjs';

const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const summary = read(path.join(OUTPUT_DIR, 'scoring-all.json'));
const criteria = read(path.join(OUTPUT_DIR, 'criteria-verdicts.json'));
const preRegistration = read(path.join(FROZEN_DIR, 'pre-registration.json'));
const freezeSummary = read(path.join(FROZEN_DIR, 'freeze-summary.json'));
const human = read(path.join(FROZEN_DIR, 'human-annotations.json'));
const acceptance = read(path.join(FROZEN_DIR, 'selling-point-acceptance.json'));

const fmtSec = value => (value === null || value === undefined ? '—' : `${(value / 1000).toFixed(1)} s`);
const fmtUsAsMs = value => (value === null || value === undefined ? '—' : `${(value / 1000).toFixed(1)} ms`);
const pct = (hit, total) => (total ? `${hit}/${total}（${Math.round((hit / total) * 100)}%）` : '—');

const groupOrder = GROUPS.map(group => group.id);
const lines = [];
const push = line => lines.push(line);

push('## 一、冻结物与版本（跑模型前已落盘）');
push('');
push('| 文件 | SHA-256 | 字节 |');
push('|---|---|---|');
for (const artifact of freezeSummary.artifacts) {
  push(`| \`docs/verification/t03-dual-model-benchmark/frozen/${artifact.file}\` | \`${artifact.sha256}\` | ${artifact.bytes} |`);
}
push('');
push(`冻结时间：${freezeSummary.frozenAt}；预登记判据冻结时间：${preRegistration.frozenAt}（**早于第一次真实调用**）。`);
push('');
push('关键数量：');
push('');
push(`- 样本：${freezeSummary.counts.samples} 条（G01–G10 / P01–P08 / V01–V06），原片全文件 SHA-256 与文件大小逐条核对；`);
push(`- 人工有效片段：${freezeSummary.counts.humanRanges} 条有值 + ${freezeSummary.counts.undetermined.length} 条废片（${freezeSummary.counts.undetermined.join('、')}），来源 \`annotationsSha256=${human.annotationsSha256}\`（原始网页导出已丢失，值从三处派生文件交叉恢复且逐条相等）；`);
push(`- 用途参考：可计分 ${freezeSummary.counts.usageScoredSamples} 条 = 已冻结 13 条（P01–P06、P08、V01–V06）+ 恢复 9 条（G01–G09，按画面证据重标）；P07 与 G10 单列；`);
push(`- 口播参考：${freezeSummary.counts.speechReferences} 条；`);
push(`- 原声缓存：${freezeSummary.counts.asrCacheRows} 条（其中 ${(freezeSummary.counts.asrWarmupSamples ?? []).join('、') || '无'} 由一次性补齐，四组共用，四组 ASR 调用均为 0）；`);
push(`- 详情页 ${freezeSummary.counts.detailPages} 张 + 卖点 ${freezeSummary.counts.sellingPoints} 条，清单规范化哈希 \`${freezeSummary.counts.sellingPointLibraryHash}\`，四组逐组校验相等；`);
push(`- 卖点可接受素材：${freezeSummary.counts.pointsWithAcceptableFootage}/21 条现有素材可用，${freezeSummary.counts.reshootPoints}/21 条需补拍。`);
push('');

push('## 二、四组配置与实际模型身份');
push('');
push('| 组 | 供应商 | 实际响应模型（响应里的 `model`） | 分析模式 | 首轮墙钟 | 重试追加 | 模型请求 | 首轮即完成 / 有追加 |');
push('|---|---|---|---|---:|---:|---:|---|');
for (const groupId of groupOrder) {
  const group = summary.groups[groupId];
  if (!group?.aggregates) { push(`| ${groupId} | — | — | — | — | — | — | 未运行 |`); continue; }
  const aggregates = group.aggregates;
  push(`| ${groupId} | ${groupId.startsWith('luna') ? 'gpt（公司网关）' : 'deepseek（公司网关）'} | ${(group.responseModels ?? []).join('<br>')} | ${groupId.endsWith('grid') ? '宫格 material-vision-grid/1' : '旧分图 boundary-frames/5'} | ${fmtSec(group.batchWaitMs)} | ${fmtSec(group.retryFiles?.reduce((sum, file) => sum + file.batchWaitMs, 0) ?? 0)} | ${aggregates.callCount.total} | ${aggregates.firstRoundOnlyCount} / ${aggregates.withFollowUpCount} |`);
}
push('');

push('## 三、逐组结果（24 条汇总）');
push('');
push('| 指标 | luna-individual | luna-grid | deepseek-individual | deepseek-grid |');
push('|---|---:|---:|---:|---:|');
const cell = fn => groupOrder.map(groupId => {
  const aggregates = summary.groups[groupId]?.aggregates;
  return aggregates ? fn(aggregates, groupId) : '未运行';
}).join(' | ');
push(`| 有画面观察 | ${cell(aggregates => aggregates.observed)} |`);
lines.pop();
push(`| 有画面观察 | ${groupOrder.map(groupId => `${summary.groups[groupId]?.aggregates?.observed ?? '—'}/24`).join(' | ')} |`);
push(`| 缺测（无画面观察） | ${groupOrder.map(groupId => summary.groups[groupId]?.samples?.filter(sample => !sample.observationPresent).length ?? '—').join(' | ')} |`);
push(`| 首轮失败需重试的样本 | ${cell(aggregates => aggregates.retriedSamples.length)} |`);
push(`| 参与 MAE 条数 | ${cell(aggregates => aggregates.measured)} |`);
push(`| 入点 MAE | ${cell(aggregates => fmtUsAsMs(aggregates.inMaeUs))} |`);
push(`| 出点 MAE | ${cell(aggregates => fmtUsAsMs(aggregates.outMaeUs))} |`);
push(`| 合并 MAE | ${cell(aggregates => fmtUsAsMs(aggregates.combinedMaeUs))} |`);
push(`| 合并 P90 | ${cell(aggregates => fmtUsAsMs(aggregates.combinedP90Us))} |`);
push(`| 最大绝对误差 | ${cell(aggregates => fmtUsAsMs(aggregates.maxAbsUs))} |`);
push(`| 待人工条数 | ${cell(aggregates => aggregates.needsManual.length)} |`);
push(`| 用途命中（22 条口径） | ${cell(aggregates => pct(aggregates.usage.hit, aggregates.usage.scored))} |`);
push(`| 口播身份一致（24 条） | ${cell(aggregates => pct(aggregates.speech.match, aggregates.speech.scored))} |`);
push(`| G10 废片拦截 | ${cell(aggregates => (aggregates.g10 ? (aggregates.g10.intercepted ? '拦截' : '未拦截') : '未观测'))} |`);
push(`| 模型请求总数 | ${cell(aggregates => aggregates.callCount.total)} |`);
push(`| 本机准备累计（各样本最终一次） | ${cell(aggregates => fmtSec(aggregates.localPrepMsSum))} |`);
push(`| 模型调用耗时累计（并发重叠，不等于墙钟） | ${cell(aggregates => fmtSec(aggregates.firstRoundMsSum))} |`);
push(`| 其中追加请求耗时 | ${cell(aggregates => fmtSec(aggregates.followUpMsSum))} |`);
push(`| 整批实际等待 | ${groupOrder.map(groupId => fmtSec(summary.groups[groupId]?.batchWaitMs)).join(' | ')} |`);
push('');

push('### 失败/缺测明细');
push('');
for (const groupId of groupOrder) {
  const result = summary.groups[groupId];
  if (!result?.aggregates) continue;
  const aggregates = result.aggregates;
  const missing = result.samples?.filter(sample => !sample.observationPresent).map(sample => sample.sampleId) ?? [];
  const requestFailures = [...new Set(result.samples?.flatMap(sample => sample.failures ?? []) ?? [])];
  push(`- **${groupId}**：缺测 ${missing.length} 条${missing.length ? `（${missing.join('、')}）` : ''}；`
    + `待人工 ${aggregates.needsManual.length} 条${aggregates.needsManual.length ? `（${aggregates.needsManual.join('、')}）` : ''}；`
    + `重试过的样本：${aggregates.retriedSamples.join('、') || '无'}。`);
  if (requestFailures.length) {
    push(`  - 失败请求原文（脱敏后）：${requestFailures.map(item => `HTTP ${item.httpStatus} ${(item.error ?? '').slice(0, 80)}`).join('；')}`);
  }
}
push('');

push('## 四、卖点对照素材（逐组同一份冻结清单）');
push('');
push('| 组 | 正确 | 部分正确 | 错配 | 漏配 | 误报有镜头（补拍项） | 文本模型 | 缓存 |');
push('|---|---:|---:|---:|---:|---|---|---|');
for (const groupId of groupOrder) {
  const selling = summary.groups[groupId]?.aggregates?.sellingPoints;
  if (!selling?.available) { push(`| ${groupId} | — | — | — | — | — | — | ${selling?.reason ?? '未运行'} |`); continue; }
  push(`| ${groupId} | ${selling.counts.correct} | ${selling.counts.partiallyCorrect} | ${selling.counts.mismatched} | ${selling.counts.missed} | ${selling.falsePositiveReshootItems.length ? selling.falsePositiveReshootItems.join('、') : '无'} | ${selling.textModel?.model ?? '—'} | ${selling.cached ? '命中缓存' : '新调用'} |`);
}
push('');
const withFootage = acceptance.items.filter(item => item.acceptableSampleIds.length > 0).length;
const reshoot = acceptance.items.filter(item => item.reshootNeeded).length;
push(`预登记里「必须补拍」的卖点 ${reshoot} 条，其中**完全没有可用镜头**的 ${acceptance.items.length - withFootage} 条；`
  + `有可用素材的 ${withFootage} 条里另有 ${reshoot + withFootage - acceptance.items.length} 条仍需补更贴合的镜头。`);
push('');

push('## 五、判据逐条结论（预登记阈值不许改）');
push('');
push('| 判据 | 口径 | luna-grid | deepseek-grid | luna-individual | deepseek-individual |');
push('|---|---|---|---|---|---|');
for (const criterion of criteria.criteria) {
  const verdictCell = groupId => {
    const evaluated = criterion.evaluated[groupId];
    if (!evaluated) return '—';
    if (evaluated.verdict === 'not_run' || evaluated.verdict === 'not_measurable') return evaluated.verdict;
    return `${evaluated.verdict}（${JSON.stringify(evaluated.value)} vs ${JSON.stringify(evaluated.threshold)}）`;
  };
  push(`| \`${criterion.id}\` | ${criterion.metric} ${criterion.operator} ${criterion.threshold} | ${verdictCell('luna-grid')} | ${verdictCell('deepseek-grid')} | ${verdictCell('luna-individual')} | ${verdictCell('deepseek-individual')} |`);
}
push('');

const notesFile = path.join(DOCS_DIR, 'report-notes.md');
const notes = fs.existsSync(notesFile) ? fs.readFileSync(notesFile, 'utf8') : '（缺 report-notes.md）';

const header = `# 工单 03 · 24 条双模型实拍对照验收与宫格分析转正默认

Status: 执行者报告（真实调用实测；默认值未改动，转正需用户拍板）

工单：\`.scratch/workbench-phase2-recognition-lean-gpu/issues/03-dual-model-benchmark-and-grid-default-rollout.md\`
规格：\`.scratch/workbench-phase2-recognition-lean-gpu/spec.md\` §2
数据根：\`I:\\t03-runs\\root\`（\`VACUUM INTO\` 生产库快照，生产库只读）
本报告由 \`experiments/t03-dual-model-benchmark/report.mjs\` 生成表格，结论文字来自 \`report-notes.md\`。

`;

fs.writeFileSync(path.join(DOCS_DIR, 'report.md'), `${header}${lines.join('\n')}\n\n${notes}`, 'utf8');
console.log(JSON.stringify({ ok: true, report: path.join(DOCS_DIR, 'report.md'), lines: lines.length }));
