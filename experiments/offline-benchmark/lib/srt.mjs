/**
 * SRT 生成：把各方案自己的字级时间挂成可直接拖进剪辑软件核对嘴型的字幕。
 *
 * 没有字级时间的方案必须显式标注「无字级时间」，不能拿整条均分或整句时间冒充逐字时间。
 */

const PUNCTUATION = /[，。！？；：、,.!?;:…]/u;

/** 毫秒 → `HH:MM:SS,mmm`。 */
export function formatSrtTime(milliseconds) {
  const total = Math.max(0, Math.round(milliseconds));
  const hours = Math.floor(total / 3_600_000);
  const minutes = Math.floor((total % 3_600_000) / 60_000);
  const seconds = Math.floor((total % 60_000) / 1000);
  const millis = total % 1000;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
}

/**
 * @typedef {{ startMs: number, endMs: number, text: string }} SrtCue
 */

/**
 * 渲染 SRT 文本。
 * @param {SrtCue[]} cues
 */
export function buildSrt(cues) {
  return cues
    .filter(cue => cue.text.trim() && cue.endMs > cue.startMs)
    .map((cue, index) => `${index + 1}\n${formatSrtTime(cue.startMs)} --> ${formatSrtTime(cue.endMs)}\n${cue.text.trim()}`)
    .join('\n\n')
    .concat('\n');
}

/**
 * 由字级时间切行。
 * - 句读符之后必断；
 * - 词间静音超过 `maxGapMs` 必断；
 * - 单行超过 `maxChars` 个字符断行。
 * @param {Array<{ text: string, startUs: number, endUs: number }>} words
 * @param {{ maxChars?: number, maxGapMs?: number }} [options]
 * @returns {SrtCue[]}
 */
export function cuesFromWords(words, options = {}) {
  const maxChars = options.maxChars ?? 14;
  const maxGapMs = options.maxGapMs ?? 400;
  /** @type {SrtCue[]} */
  const cues = [];
  let current = null;
  const flush = () => {
    if (!current) return;
    const text = current.text.trim();
    if (text) cues.push({ startMs: current.startMs, endMs: current.endMs, text });
    current = null;
  };
  for (const word of words ?? []) {
    const text = String(word?.text ?? '');
    if (!text.trim()) continue;
    const startMs = Math.round(Number(word.startUs) / 1000);
    const endMs = Math.round(Number(word.endUs) / 1000);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue;
    // 纯标点不单独成行：它属于上一句，挂上去再断行。
    if (!/[\p{L}\p{N}]/u.test(text)) {
      const last = current ?? cues.at(-1);
      if (last && startMs - last.endMs <= maxGapMs) {
        last.text += text;
        last.endMs = endMs;
        if (current) flush();
      }
      continue;
    }
    if (current && startMs - current.endMs > maxGapMs) flush();
    if (!current) current = { startMs, endMs, text };
    else {
      current.text += text;
      current.endMs = endMs;
    }
    const visible = current.text.replace(/\s/gu, '');
    if (PUNCTUATION.test(text) || visible.length >= maxChars) flush();
  }
  flush();
  return cues;
}

/**
 * 生成 SRT 文件内容 + 可核对元数据。
 * @param {{
 *   sampleId: string,
 *   engine: string,
 *   words?: Array<{ text: string, startUs: number, endUs: number }> | null,
 *   text?: string,
 *   wordTimestampsAvailable?: boolean,
 *   reason?: string | null,
 * }} input
 */
export function srtForSample(input) {
  const words = Array.isArray(input.words) ? input.words : [];
  const wordTimestampsAvailable = input.wordTimestampsAvailable
    ?? (words.length > 0 && words.every(word => Number.isFinite(word.startUs) && Number.isFinite(word.endUs)));
  if (!wordTimestampsAvailable || words.length === 0) {
    return {
      sampleId: input.sampleId,
      engine: input.engine,
      status: 'missing_word_timestamps',
      reason: input.reason ?? '该方案未提供字级时间，无法生成可核对嘴型的字幕；不伪造均分时间',
      content: null,
      cueCount: 0,
    };
  }
  const cues = cuesFromWords(words);
  return {
    sampleId: input.sampleId,
    engine: input.engine,
    status: cues.length ? 'generated' : 'empty_text',
    reason: cues.length ? null : '识别结果为空，没有可挂片核对的内容',
    content: cues.length ? buildSrt(cues) : null,
    cueCount: cues.length,
    firstWordStartMs: Math.round(words[0].startUs / 1000),
    lastWordEndMs: Math.round(words[words.length - 1].endUs / 1000),
  };
}
