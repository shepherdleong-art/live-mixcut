#!/usr/bin/env node
/**
 * 标注冻结（**只能由人执行**）。
 *
 * 冻结纪律来自工单「跑模型前先定答案」：人工听写、整句头尾、现场口令、逐端人工有效片段，
 * 以及剪辑师认可的数值门槛，都必须在看模型输出之前定下来。评分脚本只认 `frozen.json`。
 *
 * 用法：
 *   node experiments/offline-benchmark/freeze.mjs --check
 *       # 打印还差什么：哪些样本还是草案、哪些门槛没填、哪些端点无法判定
 *   node experiments/offline-benchmark/freeze.mjs --confirm-human --reviewer "剪辑师 A"
 *       # 校验通过后写出 frozen.json（含两份源文件的 sha256），并打印冻结摘要
 *
 * 拒绝冻结的情形（一条都不放过）：
 *   - 任一样本 `source` 不是 `human`，或 `needsHumanReview` 不是 `false`
 *   - C 组没有实际听写、或没有整句正式开口 / 说完的头尾时间
 *   - 逐端口令状态非法（present 却没填时间、absent 却填了时间）
 *   - 人工有效片段既没给入出点、也没显式标 `undetermined` 并写清原因
 *   - `thresholds.json` 任一门槛 `status` 不是 `frozen`，或 `value` 不是合法数值
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ANNOTATION_DIR, EXPERIMENT_DIR } from './lib/paths.mjs';
import { assertWritable } from './lib/guard.mjs';
import { GROUP_OF, SAMPLE_IDS, reviewProgress, validateAnnotations } from './lib/annotation-schema.mjs';

const argv = process.argv.slice(2);
const flag = name => argv.includes(`--${name}`);
const option = (name, fallback = null) => {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 && argv[index + 1] && !argv[index + 1].startsWith('--') ? argv[index + 1] : fallback;
};

const draftPath = path.join(ANNOTATION_DIR, 'draft.json');
const frozenPath = path.join(ANNOTATION_DIR, 'frozen.json');
const thresholdsPath = path.join(EXPERIMENT_DIR, 'annotations', 'thresholds.json');

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function sha256(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function printCheck(draft, thresholds) {
  console.log('── 冻结检查 ──');
  console.log(`草案文件：${fs.existsSync(draftPath) ? draftPath : '不存在（先跑一次 run-benchmark.mjs --provisional 生成草稿）'}`);
  if (!fs.existsSync(draftPath)) {
    console.log('阈门槛文件：', thresholdsPath);
    return;
  }
  const progress = reviewProgress(draft);
  const row = (label, value) => console.log(`  ${label.padEnd(22, ' ')} ${value}`);
  row('样本总数', `${SAMPLE_IDS.length}`);
  row('已标（human）', `${SAMPLE_IDS.length - progress.stillDraft.length}`);
  row('仍是草案 / 待复核', `${progress.stillDraft.length}${progress.stillDraft.length ? ` → ${progress.stillDraft.join(', ')}` : ''}`);
  row('完全缺失', `${progress.missing.length}${progress.missing.length ? ` → ${progress.missing.join(', ')}` : ''}`);
  console.log('');
  console.log('  逐条状态：');
  for (const item of progress.rows) {
    const state = !item.present ? '缺失' : item.source === 'human' && item.needsHumanReview === false ? '已标' : '草案';
    console.log(`    ${item.id}  [${GROUP_OF[item.id]}]  ${state}`);
  }
  console.log('');
  const items = Array.isArray(thresholds?.items) ? thresholds.items : [];
  const pending = items.filter(item => item.status !== 'frozen' || !Number.isFinite(item.value));
  console.log(`  门槛：${items.length} 项，未冻结 ${pending.length} 项`);
  for (const item of pending) console.log(`    ✗ ${item.id}（${item.label}）status=${item.status} value=${item.value}`);
  console.log('');
  const precheck = validateAnnotations(draft, thresholds, { requireHumanSource: true });
  console.log(`  预检：${precheck.ok ? '通过，可以执行 --confirm-human' : `未通过（${precheck.problems.length} 项）`}`);
  for (const problem of precheck.problems.slice(0, 40)) console.log(`    - ${problem}`);
}

const thresholds = readJson(thresholdsPath);
const draft = readJson(draftPath);

if (flag('check') || (!flag('confirm-human') && !flag('check'))) {
  printCheck(draft, thresholds);
  if (!flag('confirm-human')) {
    console.log('');
    console.log('本命令不会写任何文件。确认无误后由人执行：');
    console.log('  node experiments/offline-benchmark/freeze.mjs --confirm-human --reviewer "<姓名>"');
    process.exit(0);
  }
}

const reviewer = option('reviewer', null);
if (!reviewer || !reviewer.trim()) {
  console.error('拒绝冻结：必须用 --reviewer "<姓名>" 写明是谁做的听写与看片，否则无法追溯。');
  process.exit(2);
}
if (!draft) {
  console.error(`拒绝冻结：找不到草案文件 ${draftPath}。请先跑 run-benchmark.mjs --provisional 生成草稿。`);
  process.exit(2);
}
if (!thresholds) {
  console.error(`拒绝冻结：找不到门槛文件 ${thresholdsPath}。`);
  process.exit(2);
}

const validation = validateAnnotations(draft, thresholds, { requireHumanSource: true });
if (!validation.ok) {
  console.error(`拒绝冻结：标注或门槛未填完（${validation.problems.length} 项）。`);
  for (const problem of validation.problems) console.error(`  - ${problem}`);
  console.error('');
  console.error('未填完的标注不能冻结；草稿标注的评分只能以 --provisional 降级出报告，结论不可用于上线判定。');
  process.exit(4);
}

const frozen = {
  ...draft,
  source: 'human',
  needsHumanReview: false,
  version: draft.version,
  frozenAt: new Date().toISOString(),
  reviewer: reviewer.trim(),
  frozenSources: {
    draft: { path: draftPath, sha256: sha256(draftPath) },
    thresholds: { path: thresholdsPath, sha256: sha256(thresholdsPath) },
  },
};

const target = assertWritable(frozenPath);
fs.writeFileSync(target, `${JSON.stringify(frozen, null, 2)}\n`, 'utf8');

console.log('冻结完成。');
console.log(`  人工标注：${frozenPath}`);
console.log(`  评审人：${frozen.reviewer}`);
console.log(`  冻结时间：${frozen.frozenAt}`);
console.log(`  草案 sha256：${frozen.frozenSources.draft.sha256}`);
console.log(`  门槛 sha256：${frozen.frozenSources.thresholds.sha256}`);
console.log('');
console.log('接下来用同一份标注评所有方案：');
console.log('  node experiments/offline-benchmark/run-benchmark.mjs');
