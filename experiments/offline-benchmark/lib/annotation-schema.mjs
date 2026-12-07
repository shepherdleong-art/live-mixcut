/**
 * 标注文件的结构校验（纯逻辑，可单测）。
 *
 * 冻结纪律：在看到模型输出之前，人工答案必须先冻结。
 * 这里只做「结构是否完整」的机械校验 —— 不替任何人判断听写是否准确。
 */

export const ANNOTATION_VERSION = 'offline-benchmark-annotations/1';

export const SAMPLE_IDS = Object.freeze([
  'G01', 'G02', 'G03', 'G04', 'G05', 'G06', 'G07', 'G08', 'G09', 'G10',
  'P01', 'P02', 'P03', 'P04', 'P05', 'P06', 'P07', 'P08',
  'V01', 'V02', 'V03', 'V04', 'V05', 'V06',
]);

const GROUP_OF = Object.freeze(Object.fromEntries(SAMPLE_IDS.map(id => [id, id.startsWith('G') ? 'A' : id.startsWith('P') ? 'B' : 'C'])));

/**
 * @typedef {{
 *   source?: string,
 *   needsHumanReview?: boolean,
 *   referenceTranscript: string,
 *   transcriptStatus: 'formal_speech' | 'no_formal_speech' | 'undetermined',
 *   sentenceStartUs: number | null,
 *   sentenceEndUs: number | null,
 *   startCommand: { text: string, startUs: number, endUs: number } | null,
 *   endCommand: { text: string, startUs: number, endUs: number } | null,
 *   startCommandStatus: 'present' | 'absent' | 'undetermined',
 *   endCommandStatus: 'present' | 'absent' | 'undetermined',
 *   effectiveRange: { inUs: number | null, outUs: number | null, undetermined: boolean, reason: string },
 *   notes: string,
 * }} SampleAnnotation
 */

function isNonNegativeInt(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

/**
 * 校验一条样本标注。
 * @param {string} id
 * @param {SampleAnnotation | undefined} annotation
 * @param {{ requireHumanSource: boolean, source?: string }} options
 * @returns {string[]} 问题列表（空 = 通过）
 */
export function validateSample(id, annotation, options) {
  const problems = [];
  const group = GROUP_OF[id];
  if (!annotation || typeof annotation !== 'object') return [`${id}: 缺少标注`];
  if (options.requireHumanSource && annotation.source !== 'human') {
    problems.push(`${id}: source 必须是 "human"（当前 ${JSON.stringify(annotation.source ?? null)}）；草案标注不能冻结`);
  }
  if (options.requireHumanSource && annotation.needsHumanReview !== false) {
    problems.push(`${id}: needsHumanReview 必须显式为 false 才能冻结`);
  }

  const transcript = typeof annotation.referenceTranscript === 'string' ? annotation.referenceTranscript.trim() : '';
  const status = annotation.transcriptStatus;
  if (!['formal_speech', 'no_formal_speech', 'undetermined'].includes(status)) {
    problems.push(`${id}: transcriptStatus 必须是 formal_speech / no_formal_speech / undetermined`);
  }
  if (group === 'C') {
    if (status !== 'formal_speech') problems.push(`${id}: C 组口播样本必须标 transcriptStatus="formal_speech"`);
    if (!transcript) problems.push(`${id}: C 组必须填 actual 听写（referenceTranscript），不能用计划台词代替`);
    if (!isNonNegativeInt(annotation.sentenceStartUs) || !isNonNegativeInt(annotation.sentenceEndUs)) {
      problems.push(`${id}: C 组必须标出整句正式开口与说完的头尾时间（sentenceStartUs / sentenceEndUs）`);
    } else if (annotation.sentenceEndUs <= annotation.sentenceStartUs) {
      problems.push(`${id}: 整句头尾时间必须递增`);
    }
  }
  if (status === 'formal_speech' && !transcript) {
    problems.push(`${id}: transcriptStatus 为 formal_speech 时必须填 referenceTranscript`);
  }

  for (const [side, label] of [['start', '开拍'], ['end', '停拍']]) {
    const commandStatus = annotation[`${side}CommandStatus`];
    if (!['present', 'absent', 'undetermined'].includes(commandStatus)) {
      problems.push(`${id}: ${side}CommandStatus 必须是 present / absent / undetermined`);
    }
    const command = annotation[`${side}Command`];
    if (commandStatus === 'present') {
      if (!command || typeof command.text !== 'string' || !command.text.trim()) {
        problems.push(`${id}: ${side}CommandStatus=present 时必须填 ${label}口令文本`);
      } else if (!isNonNegativeInt(command.startUs) || !isNonNegativeInt(command.endUs) || command.endUs <= command.startUs) {
        problems.push(`${id}: ${label}口令时间非法（需 startUs < endUs 且非负整数）`);
      }
    }
    if (commandStatus === 'absent' && command) {
      problems.push(`${id}: ${side}CommandStatus=absent 时不能同时填 ${label}口令`);
    }
  }

  const range = annotation.effectiveRange;
  if (!range || typeof range !== 'object') {
    problems.push(`${id}: 缺少 effectiveRange（逐端人工有效片段）`);
  } else if (range.undetermined) {
    if (!range.reason || !String(range.reason).trim()) {
      problems.push(`${id}: 端点标为无法判定时必须写清原因`);
    }
  } else if (!isNonNegativeInt(range.inUs) || !isNonNegativeInt(range.outUs)) {
    problems.push(`${id}: effectiveRange 必须同时给出入点与出点（微秒非负整数），或显式 undetermined + 原因`);
  } else if (range.outUs <= range.inUs) {
    problems.push(`${id}: effectiveRange 出点必须晚于入点`);
  }
  return problems;
}

/**
 * 校验整份标注文档。
 * @param {{
 *   version?: string,
 *   source?: string,
 *   needsHumanReview?: boolean,
 *   samples?: Record<string, SampleAnnotation>,
 *   frozenAt?: string | null,
 *   reviewer?: string | null,
 * }} doc
 * @param {{ status?: string, items: Array<{ id: string, label: string, status: string, value: number | null }> } | null} [thresholds]
 * @param {{ requireHumanSource?: boolean }} [options]
 */
export function validateAnnotations(doc, thresholds = null, options = {}) {
  const requireHumanSource = options.requireHumanSource ?? true;
  const problems = [];
  const warnings = [];
  if (!doc || typeof doc !== 'object') {
    return { ok: false, problems: ['标注文档不是对象'], warnings: [] };
  }
  if (doc.version !== ANNOTATION_VERSION) {
    problems.push(`标注版本必须是 ${ANNOTATION_VERSION}（当前 ${JSON.stringify(doc.version ?? null)}）`);
  }
  if (requireHumanSource) {
    if (doc.source !== 'human') problems.push(`顶层 source 必须是 "human"（当前 ${JSON.stringify(doc.source ?? null)}）`);
    if (doc.needsHumanReview !== false) problems.push('顶层 needsHumanReview 必须显式为 false');
    if (!doc.frozenAt) problems.push('缺少 frozenAt（冻结时间）');
    if (!doc.reviewer || !String(doc.reviewer).trim()) problems.push('缺少 reviewer（执行冻结的人）');
  }
  const samples = doc.samples && typeof doc.samples === 'object' ? doc.samples : {};
  const missing = SAMPLE_IDS.filter(id => !(id in samples));
  const extra = Object.keys(samples).filter(id => !SAMPLE_IDS.includes(id));
  if (missing.length) problems.push(`缺少样本标注：${missing.join(', ')}`);
  if (extra.length) problems.push(`出现未列入固定样本集的编号：${extra.join(', ')}`);
  for (const id of SAMPLE_IDS) {
    problems.push(...validateSample(id, samples[id], { requireHumanSource }));
  }
  if (thresholds) {
    const items = Array.isArray(thresholds.items) ? thresholds.items : [];
    if (items.length === 0) problems.push('thresholds.json 没有任何门槛项');
    for (const item of items) {
      if (item.status !== 'frozen') problems.push(`门槛「${item.label ?? item.id}」尚未冻结（status=${item.status ?? 'missing'}）`);
      if (!Number.isFinite(item.value)) problems.push(`门槛「${item.label ?? item.id}」缺少冻结数值 value`);
    }
    if (thresholds.status !== 'frozen') problems.push(`thresholds.json 顶层 status 必须是 "frozen"（当前 ${JSON.stringify(thresholds.status ?? null)}）`);
  }
  if (problems.length === 0) warnings.push('结构校验通过；听写准确性与端点的正确性仍需剪辑师本人负责');
  return { ok: problems.length === 0, problems, warnings };
}

/** 统计草稿里还有多少条需要人看。 */
export function reviewProgress(doc) {
  const samples = doc?.samples ?? {};
  const rows = SAMPLE_IDS.map(id => {
    const annotation = samples[id];
    return {
      id,
      group: GROUP_OF[id],
      present: Boolean(annotation),
      source: annotation?.source ?? null,
      needsHumanReview: annotation?.needsHumanReview ?? null,
    };
  });
  return {
    rows,
    missing: rows.filter(row => !row.present).map(row => row.id),
    stillDraft: rows.filter(row => row.source !== 'human' || row.needsHumanReview !== false).map(row => row.id),
  };
}

export { GROUP_OF };
