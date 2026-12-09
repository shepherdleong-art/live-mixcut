/**
 * 工单 03（24 条双模型实拍对照验收）实验台的路径与常量。
 *
 * 与 `experiments/offline-benchmark/lib/paths.mjs` 同一套纪律：所有产物写在仓库外或
 * 被 `.gitignore` 忽略的 `outputs/` 下，原片目录只读。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXPERIMENT_DIR = path.resolve(fileURLToPath(new URL('..', import.meta.url)), '..');
export const REPO_ROOT = path.resolve(EXPERIMENT_DIR, '..');

/** 生产数据根（只读源）：快照一律 VACUUM INTO 出来，不原地改。 */
export const LIVE_DATA_ROOT = 'I:\\LiveMixcutData';
export const LIVE_DB = path.join(LIVE_DATA_ROOT, 'data', 'workbench.db');

/**
 * 第一阶段证据在**主检出**的 outputs/ 下（outputs/ 被 gitignore，不会进 worktree）。
 * 这些文件只读引用，不复制进本次产物。
 */
export const PHASE1_ROOT = 'I:\\实拍混剪工作台-PUIKIN\\outputs\\verification';

/** 本工单的隔离运行根（仓库外）：一个数据根 + 四个项目，共 4 个 DB 副本共用同一库。 */
export const RUN_ROOT = 'I:\\t03-runs';
export const DATA_ROOT = path.join(RUN_ROOT, 'root');

/** 证据目录：大产物（抽帧、组内原始结果）留在仓库外，避免污染 worktree 工作区。 */
export const OUTPUT_DIR = path.join(RUN_ROOT, 'artifacts');
export const SCORES_DIR = process.env.T03_SCORES_DIR || OUTPUT_DIR;
export const FROZEN_DIR = path.join(OUTPUT_DIR, 'frozen');
export const RAW_DIR = path.join(OUTPUT_DIR, 'raw');

/** 需要进版本库的冻结物与报告副本（可审计交付物）。 */
export const DOCS_DIR = path.join(REPO_ROOT, 'docs', 'verification', 't03-dual-model-benchmark');
export const DOCS_FROZEN_DIR = path.join(DOCS_DIR, 'frozen');

/** 第一阶段（工单 01/07）已落盘的只读证据。 */
export const PHASE1 = {
  boundaryReplay: path.join(PHASE1_ROOT, '01-offline-benchmark', 'boundary-replay', 'results.json'),
  manifest: path.join(PHASE1_ROOT, '01-offline-benchmark', 'manifest.json'),
  routingReplay: path.join(PHASE1_ROOT, '07-vision-grid', 'routing-replay', 'results.json'),
  references: path.join(PHASE1_ROOT, '07-vision-grid', 'references.frozen.json'),
  historicalCache: path.join(PHASE1_ROOT, '07-vision-grid', 'workbench-dry-run', 'historical-cache-candidates.json'),
  onlineG07G09: path.join(PHASE1_ROOT, '07-vision-grid', 'workbench-online-G07-G09', 'results.json'),
  samplesManifest: path.join(REPO_ROOT, 'experiments', 'offline-benchmark', 'offline', 'samples.json'),
};

/** 四组：模型 × 分析模式。组 id 同时是项目名的后缀，便于在库里认出来。 */
export const GROUPS = Object.freeze([
  { id: 'luna-individual', providerId: 'gpt', providerLabel: 'Luna', analysisMode: 'individual', dynamicGrid: false },
  { id: 'luna-grid', providerId: 'gpt', providerLabel: 'Luna', analysisMode: 'grid', dynamicGrid: true },
  { id: 'deepseek-individual', providerId: 'deepseek', providerLabel: 'DeepSeek', analysisMode: 'individual', dynamicGrid: false },
  { id: 'deepseek-grid', providerId: 'deepseek', providerLabel: 'DeepSeek', analysisMode: 'grid', dynamicGrid: true },
]);

export const PROVIDER_MODELS = Object.freeze({
  gpt: 'GPT-5-6-Luna-Standard',
  deepseek: 'DeepSeek-V4-1-Flash-OpenAi',
});

/** 冻结的详情页来源项目：2 张 XM1A 详情长图 + 21 条已提取卖点库。 */
export const DETAIL_SOURCE = Object.freeze({
  projectId: '09267867-c0e6-4e0a-86bc-9b34301126c5',
  libraryId: 'fdc03bad-949c-4891-8cb8-76672b06674b',
});

export function groupById(id) {
  const found = GROUPS.find(group => group.id === id);
  if (!found) throw new Error(`未知分组：${id}`);
  return found;
}

export function scoringPath(groupId) {
  return path.join(SCORES_DIR, `scoring-${groupId}.json`);
}

export function rawGroupPath(groupId) {
  return path.join(RAW_DIR, `${groupId}.json`);
}
