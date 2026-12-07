/**
 * 现行在线语音识别（火山「大模型录音文件极速版」）。
 *
 * 直接复用生产适配器 `lib/media-core/adapters/volc-asr.ts`，实验侧只负责：
 * - 从 `%APPDATA%\LiveMixcut\.env.local` **只读**加载 Key（绝不写进任何提交物、日志或报告）；
 * - 抽 16 kHz 单声道 wav 作为识别输入；
 * - 把结果与耗时原样落盘，失败时把错误类别写清楚供报告记缺测。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createVolcFlashAsrAdapter } from '../../../lib/media-core/adapters/volc-asr.ts';
import { PRODUCTION_ENV_LOCAL, AUDIO_DIR } from './paths.mjs';
import { assertWritable } from './guard.mjs';
import { extractAsrWav, probeVideo } from './media.mjs';

/** 只解析 `.env.local` 里实验需要的键，其余一概不读。 */
const WANTED_KEYS = Object.freeze([
  'CREATIVE_STUDIO_VOLC_ASR_API_KEY',
  'CREATIVE_STUDIO_VOLC_ASR_URL',
  'CREATIVE_STUDIO_VOLC_ASR_RESOURCE_ID',
]);

/** 去掉可能的引号；不做任何值展开。 */
function parseValue(raw) {
  const trimmed = raw.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * 只读加载生产环境变量。
 * 返回的对象只给适配器用；调用方不得打印、序列化或写进日志。
 * @returns {{ env: Record<string, string | undefined>, keyPresent: boolean, filePresent: boolean }}
 */
export function loadVolcEnv() {
  if (!fs.existsSync(PRODUCTION_ENV_LOCAL)) {
    return { env: {}, keyPresent: false, filePresent: false };
  }
  /** @type {Record<string, string | undefined>} */
  const env = {};
  for (const line of fs.readFileSync(PRODUCTION_ENV_LOCAL, 'utf8').split(/\r?\n/u)) {
    const match = /^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/u.exec(line);
    if (!match) continue;
    const [, key, value] = match;
    if (WANTED_KEYS.includes(key)) env[key] = parseValue(value);
  }
  // 实验跑数使用隔离数据根，避免任何代码路径回落到生产数据库。
  return { env, keyPresent: Boolean(env.CREATIVE_STUDIO_VOLC_ASR_API_KEY), filePresent: true };
}

/** 抽取（或复用）16 kHz 单声道 wav，并返回真实音频长度。 */
export function ensureAsrWav(sampleId, file) {
  const target = assertWritable(path.join(AUDIO_DIR, `${sampleId}.wav`));
  if (!fs.existsSync(target)) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    extractAsrWav(file, target);
  }
  const probe = probeVideo(target);
  if (!probe.durationUs) throw new Error(`wav 长度不可用：${probe.probeError ?? 'ffprobe 未返回时长'}`);
  return { wavPath: target, durationUs: probe.durationUs };
}

/**
 * 跑一条在线识别。
 * @param {{ sampleId: string, file: string, env: Record<string, string | undefined> }} input
 */
export async function transcribeOnline(input) {
  const startedAt = Date.now();
  const adapter = createVolcFlashAsrAdapter(input.env);
  if (!adapter.configured) {
    return {
      sampleId: input.sampleId, status: 'unconfigured', engine: 'online-volc',
      reason: '未配置 CREATIVE_STUDIO_VOLC_ASR_API_KEY（%APPDATA%\\LiveMixcut\\.env.local 里没有该项）',
      wallMs: Date.now() - startedAt,
    };
  }
  const { wavPath, durationUs } = ensureAsrWav(input.sampleId, input.file);
  try {
    const result = await adapter.transcribe({ audioPath: wavPath, durationUs });
    return {
      sampleId: input.sampleId,
      status: result.noSpeech ? 'no_speech' : 'transcribed',
      engine: 'online-volc',
      identity: adapter.identity,
      wavPath,
      audioDurationUs: durationUs,
      text: result.text,
      words: result.words,
      wordTimestampsAvailable: result.words.length > 0,
      noSpeech: result.noSpeech ?? null,
      wallMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      sampleId: input.sampleId,
      status: 'failed',
      engine: 'online-volc',
      identity: adapter.identity,
      wavPath,
      audioDurationUs: durationUs,
      reason: error instanceof Error ? error.message : String(error),
      wallMs: Date.now() - startedAt,
    };
  }
}
