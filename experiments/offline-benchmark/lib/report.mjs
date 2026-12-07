/**
 * 中文报告渲染。
 *
 * 纪律：
 * - 报告里**不写死任何结论**。通过/未通过完全由 `lib/thresholds.mjs` 逐项判定机械推出。
 * - 最终结论区一律写「待人工验收」，不替用户签字。
 * - 草案标注（`--provisional`）时，首行必须印「草案标注，非人工冻结，结论不可用于上线判定」。
 * - 缺测一律点名具体原因，不留空白。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERDICT } from './thresholds.mjs';
import { formatSeconds, formatTimecode } from './boundary.mjs';

const TEMPLATE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'report', 'template.md');

export const PROVISIONAL_BANNER = [
  '> ⚠️ **草案标注，非人工冻结，结论不可用于上线判定。**',
  '> 当前评分使用的是自动生成的草案标注（`source: "draft"`、`needsHumanReview: true`）与未冻结的门槛（`status: "pending"`）。',
  '> 本报告里的数字只用于让人判断「值不值得继续做」，不能作为解锁工单 07 的依据。',
  '',
  '',
].join('\n');

/** 极简模板替换：`{{KEY}}` → 值；值缺失时保留占位符以便一眼看出漏填。 */
export function renderTemplate(template, values) {
  return template.replace(/\{\{([A-Z0-9_]+)\}\}/gu, (match, key) => (key in values ? String(values[key]) : match));
}

/** 渲染 Markdown 表格；单元格里的 `|` 自动转义。 */
export function table(headers, rows) {
  const escape = (value) => String(value ?? '—').replace(/\|/gu, '\\|').replace(/\n/gu, ' ');
  const lines = [
    `| ${headers.map(escape).join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map(row => `| ${row.map(escape).join(' | ')} |`),
  ];
  return lines.join('\n');
}

export function formatRatio(value, digits = 2) {
  if (!Number.isFinite(value)) return '不适用';
  return `${(value * 100).toFixed(digits)}%`;
}

export function formatCount(value, total) {
  if (!Number.isFinite(value)) return '缺测';
  return total == null ? `${value}` : `${value} / ${total}`;
}

export function formatMs(value) {
  if (!Number.isFinite(value)) return '缺测';
  return value >= 1000 ? `${(value / 1000).toFixed(2)} s` : `${Math.round(value)} ms`;
}

export function formatMiB(value) {
  if (!Number.isFinite(value)) return '缺测';
  return `${value.toFixed(1)} MiB`;
}

export function formatUsOrDash(value) {
  return Number.isFinite(value) ? `${(value / 1000).toFixed(0)} ms` : '—';
}

/** 草案/冻结横幅。 */
export function renderProvisionalBanner(provisional) {
  return provisional ? PROVISIONAL_BANNER : '';
}

/**
 * 最终结论区：**永远**留给人，不写「通过」。
 * @param {{ status: string, unlock07: boolean, blockedReasons: string[], counts: Record<string, number> }} evaluated
 * @param {{ provisional: boolean }} options
 */
export function renderConclusionBlock(evaluated, options) {
  const lines = [];
  lines.push('**本报告的最终结论：「待人工验收」。**');
  lines.push('');
  lines.push('工单 01 的验收要求是剪辑师本人核对报告后给出结论，脚本不代替签字。下列内容只是机械汇总，供核对时引用：');
  lines.push('');
  const counts = evaluated.counts ?? {};
  lines.push(`- 门槛判定合计：通过 ${counts[VERDICT.PASS] ?? 0} 项、未通过 ${counts[VERDICT.FAIL] ?? 0} 项、证据不足 ${counts[VERDICT.INSUFFICIENT] ?? 0} 项、待定 ${counts[VERDICT.PENDING] ?? 0} 项。`);
  lines.push(`- 机械状态：\`${evaluated.status}\`；是否满足「解锁工单 07」的机械条件：**${evaluated.unlock07 ? '是' : '否'}**。`);
  if (evaluated.blockedReasons?.length) {
    lines.push('- 阻塞项：');
    for (const reason of evaluated.blockedReasons) lines.push(`  - ${reason}`);
  }
  if (options.provisional) {
    lines.push('');
    lines.push('> 本次运行使用草案标注与未冻结门槛，即使机械状态显示「通过」也不构成上线依据。');
  }
  lines.push('');
  lines.push('剪辑师核对后请在本文件末尾或工单 Comments 写明：');
  lines.push('1. 两项实验各自的结论（通过 / 不通过 / 需补证据）；');
  lines.push('2. 认可的门槛实测值；');
  lines.push('3. 离线模型选择与版本；');
  lines.push('4. 本机直出阈值与疑难镜头的处理方式；');
  lines.push('5. 缺测范围是否接受，以及是否解锁工单 07。');
  return lines.join('\n');
}

/** 门槛判定表。 */
export function renderThresholdTable(evaluated) {
  const rows = (evaluated.results ?? []).map(item => [
    item.label,
    `${item.comparatorLabel} ${Number.isFinite(item.frozenValue) ? item.frozenValue : (Number.isFinite(item.preset) ? `${item.preset}（预设）` : '待定')}`,
    item.actual == null ? '缺测' : formatActual(item.actual, item.unit),
    item.verdict,
    item.referenceVerdict,
    item.reason,
  ]);
  if (rows.length === 0) return '（没有门槛项）';
  const head = table(
    ['门槛', '冻结值', '实测值', '判定', '参考判定（按预设值，非上线依据）', '说明'],
    rows,
  );
  return [
    head,
    '',
    `汇总：通过 ${evaluated.counts[VERDICT.PASS] ?? 0}、未通过 ${evaluated.counts[VERDICT.FAIL] ?? 0}、证据不足 ${evaluated.counts[VERDICT.INSUFFICIENT] ?? 0}、待定 ${evaluated.counts[VERDICT.PENDING] ?? 0}；机械状态 \`${evaluated.status}\`。`,
  ].join('\n');
}

function formatActual(value, unit) {
  switch (unit) {
    case 'ratio': return formatRatio(value);
    case 'ms': return formatMs(value);
    case 'us': return formatUsOrDash(value);
    case 'MiB': return formatMiB(value);
    default: return String(value);
  }
}

/** 剪辑师勾选用的核对表：24 条逐条一行，留「通过 / 不通过」空列。 */
export function renderChecklistTable(sampleIds, notes = {}) {
  return table(
    ['编号', '组', '核对项', '通过', '不通过', '备注'],
    sampleIds.flatMap(id => [
      [id, groupOf(id), '离线识别字准度与字级时间', '☐', '☐', notes[`${id}:asr`] ?? ''],
      [id, groupOf(id), '本机有效片段入出点', '☐', '☐', notes[`${id}:boundary`] ?? ''],
    ]),
  );
}

function groupOf(id) {
  return id.startsWith('G') ? 'A 组' : id.startsWith('P') ? 'B 组' : 'C 组';
}

/**
 * 缺测表。同范围 + 同原因 + 同复现命令的条目折叠成一行，避免 24 条重复把表撑爆。
 * 折叠只合并**相同原因**，不同原因仍然分开列。
 */
export function renderMissingTable(items) {
  if (!items.length) return '本次运行没有缺测项。';
  const groups = new Map();
  for (const item of items) {
    // 只按「范围 + 原因」分组：复现命令里含样本编号，不能进 key，否则每条都会独立成行。
    const key = `${item.scope}\u0000${item.reason}`;
    if (!groups.has(key)) {
      groups.set(key, { scope: item.scope, reason: item.reason, command: item.command ?? null, targets: [] });
    }
    groups.get(key).targets.push(item.target);
  }
  const rows = [...groups.values()].map(group => {
    // 复现命令里的样本编号统一换成 <编号>，这样同一原因才能折叠成一行。
    const command = group.command && group.targets[0]
      ? group.command.split(group.targets[0]).join('<编号>')
      : (group.command ?? null);
    return [
      group.scope,
      group.targets.length > 1 ? `${group.targets.length} 条：${group.targets.join('、')}` : group.targets[0],
      group.reason,
      command ?? '—',
    ];
  });
  return table(['范围', '样本 / 模块', '缺测原因', '复现命令'], rows);
}

/** 读取提交进版本库的报告模板。 */
export function loadTemplate() {
  return fs.readFileSync(TEMPLATE_PATH, 'utf8');
}

/** 边界逐端表格（本机 / AI 基线共用）。 */
export function renderBoundaryTable(comparisons, options = {}) {
  const label = options.predictedLabel ?? '本机';
  const rows = comparisons.map(item => [
    item.sampleId,
    formatTimecode(item.predicted?.inUs),
    formatTimecode(item.truth?.inUs),
    formatSeconds(item.inEdge.errorUs),
    formatTimecode(item.predicted?.outUs),
    formatTimecode(item.truth?.outUs),
    formatSeconds(item.outEdge.errorUs),
    item.confidence === 'high' ? '高（直出）' : item.confidence === 'review' ? '低（需复核）' : '缺测',
    item.status === 'undetermined' ? '人工端点未定（单列）'
      : item.inEdge.verdict === 'wrong_direct' || item.outEdge.verdict === 'wrong_direct' ? '**错误直出**'
        : item.inEdge.verdict === 'review_required' || item.outEdge.verdict === 'review_required' ? '转交复核'
          : '正确直出',
  ]);
  if (rows.length === 0) return `（${label}：本次没有可用结果）`;
  return table(
    ['编号', `${label}入点`, '人工入点', '入点偏差', `${label}出点`, '人工出点', '出点偏差', '置信度', '结论'],
    rows,
  );
}

/** 误差分布表。 */
export function renderDistributionTable(label, stats) {
  if (!stats || stats.count === 0) return `（${label}：没有可统计的样本）`;
  return table(
    ['指标', '数值'],
    [
      ['样本数', stats.count],
      ['平均有方向偏差', formatSeconds(stats.meanSignedUs)],
      ['平均绝对误差 MAE', formatSeconds(stats.maeUs)],
      ['绝对误差中位数', formatSeconds(stats.medianAbsUs)],
      ['绝对误差 P90', formatSeconds(stats.p90AbsUs)],
      ['绝对误差最大值', formatSeconds(stats.maxAbsUs)],
      ...stats.buckets.map(bucket => [`绝对误差 ${bucket.label}`, `${bucket.count} 条`]),
    ],
  );
}

export { VERDICT };
