/**
 * 路径与外部工具位置。
 *
 * 所有产物一律落在 `outputs/verification/01-offline-benchmark/`（该目录被 .gitignore 忽略），
 * 代码与模板落在 `experiments/offline-benchmark/`。两条真实素材目录只读，本文件只声明路径，
 * 任何写入都必须经过 `lib/guard.mjs` 的只读断言。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ffmpegStatic from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';

/** `experiments/offline-benchmark` 的绝对路径。 */
export const EXPERIMENT_DIR = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
export const REPO_ROOT = path.resolve(EXPERIMENT_DIR, '..', '..');

export const OUTPUT_DIR = path.join(REPO_ROOT, 'outputs', 'verification', '01-offline-benchmark');
export const RAW_DIR = path.join(OUTPUT_DIR, 'raw');
export const SRT_DIR = path.join(OUTPUT_DIR, 'srt');
export const ANNOTATION_DIR = path.join(OUTPUT_DIR, 'annotations');
export const WORK_DIR = path.join(OUTPUT_DIR, 'work');
export const AUDIO_DIR = path.join(WORK_DIR, 'audio');
export const FRAME_DIR = path.join(WORK_DIR, 'frames');
export const BADCASE_DIR = path.join(OUTPUT_DIR, 'badcases');

/**
 * 并行子代理（离线模型实现方）写入的共享结果目录。
 * 编排脚本按「自己的 outputs 优先，缺失则读共享目录」复用，避免重复跑模型。
 * 可用 `OFFLINE_BENCHMARK_SHARED_DIR` 覆盖；默认值与历史约定保持一致。
 */
export const SHARED_OFFLINE_DIR = process.env.OFFLINE_BENCHMARK_SHARED_DIR
  ? path.resolve(process.env.OFFLINE_BENCHMARK_SHARED_DIR)
  : path.join('I:\\', 'offline-benchmark-results', 'raw', 'offline');

/** 只读素材根目录。任何写入都必须被 `assertWritable` 拒绝。 */
export const READ_ONLY_SOURCE_ROOTS = Object.freeze([
  'G:\\2026\\20260123-UY1X-柜子-uki\\素材',
  'P:\\06 品牌部\\14 X美工策划盘\\【16】内容摄制组\\【2】2026年\\【1】项目\\【6】AI项目\\【5】1品多条实拍测试\\XM1A-抖音合拍项目\\素材预处理',
]);

export const FFMPEG = ffmpegStatic;
export const FFPROBE = ffprobeStatic.path;

/** 离线 ASR 默认解释器；可用 `--offline-python` 或 `OFFLINE_BENCHMARK_PYTHON` 覆盖。 */
export const DEFAULT_OFFLINE_PYTHON = process.env.OFFLINE_BENCHMARK_PYTHON
  ? path.resolve(process.env.OFFLINE_BENCHMARK_PYTHON)
  : 'I:\\asr-bench-venv\\Scripts\\python.exe';

/** 生产配置（只读）。密钥只从环境变量读，绝不写进任何提交物或日志。 */
export const PRODUCTION_ENV_LOCAL = path.join(
  process.env.APPDATA ?? '',
  'LiveMixcut',
  '.env.local',
);
export const PRODUCTION_CONFIG_YAML = path.join(process.env.APPDATA ?? '', 'LiveMixcut', 'config.yaml');

export const RAW_ONLINE_DIR = path.join(RAW_DIR, 'online');
export const RAW_LOCAL_BOUNDARY_DIR = path.join(RAW_DIR, 'local-boundary');
export const RAW_AI_BOUNDARY_DIR = path.join(RAW_DIR, 'ai-boundary');

/** @param {string} engine */
export function rawOfflineDir(engine) {
  return path.join(RAW_DIR, 'offline', engine);
}

/** 评分只认这两个离线引擎目录名。 */
export const OFFLINE_ENGINES = Object.freeze(['engine-a', 'fireredasr2']);
