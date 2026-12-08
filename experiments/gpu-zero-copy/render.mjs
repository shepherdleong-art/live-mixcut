/**
 * 单条渲染：构建滤镜图 → 交给生产编码器选择器（lib/media-core/export-video-encoder.ts 的
 * runExportVideo，h264_nvenc p5 / 逐级回退）→ 校验产物 → 返回计时与像素格式取证。
 *
 * 计时口径（工单）：提交导出 → 可交付 MP4 校验通过（不是 ffmpeg 退出）。
 */
import fsp from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  evidenceRoot, probeMedia, countFrames, resolveFfmpegPath,
} from './lib/util.mjs';
import {
  buildCurrentPipeline, buildGpuPipeline, loadProductionOverlayFilter, sampleDir,
} from './lib/graph.mjs';

const pipelineModulesPromise = (async () => {
  await loadProductionOverlayFilter();
  const encoder = await import(new URL('../../lib/media-core/export-video-encoder.ts', import.meta.url).href);
  const contract = await import(new URL('../../lib/media-core/render-contract.ts', import.meta.url).href);
  const presets = await import(new URL('../../lib/live-mixcut/output-presets.ts', import.meta.url).href);
  return { runExportVideo: encoder.createExportVideoRunner(), contract, presets };
})();

export function loadManifest() {
  const manifestPath = path.join(sampleDir(), 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`样本清单不存在：${manifestPath}；先运行 node experiments/gpu-zero-copy/build-sample.mjs`);
  }
  return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
}

/** 与生产 batch-renderer 的产物校验等价（宽度/高度/帧率/时长/音轨/编码/像素格式/采样率/容器）。 */
async function verifyOutput(filePath, manifest) {
  const media = await probeMedia(filePath);
  const frames = await countFrames(filePath);
  const expected = manifest.output;
  const problems = [];
  if (!media.video) problems.push('没有视频流');
  if (media.video?.width !== expected.width) problems.push(`宽度 ${media.video?.width} != ${expected.width}`);
  if (media.video?.height !== expected.height) problems.push(`高度 ${media.video?.height} != ${expected.height}`);
  if (Math.abs((media.video?.fps ?? 0) - expected.fps) > 0.2) problems.push(`帧率 ${media.video?.fps} != ${expected.fps}`);
  if (media.video?.codec !== 'h264') problems.push(`视频编码 ${media.video?.codec} != h264`);
  if (media.video?.pixFmt !== 'yuv420p') problems.push(`像素格式 ${media.video?.pixFmt} != yuv420p`);
  if (!media.audio) problems.push('没有音轨');
  if (media.audio?.codec !== 'aac') problems.push(`音频编码 ${media.audio?.codec} != aac`);
  if (media.audio?.sampleRate !== 48000) problems.push(`采样率 ${media.audio?.sampleRate} != 48000`);
  const durationSec = Number(media.format?.duration ?? 0);
  if (Math.abs(durationSec - expected.totalSec) > 0.12) problems.push(`时长 ${durationSec.toFixed(3)} 与 ${expected.totalSec} 相差 >0.12s`);
  if (!String(media.format?.format_name ?? '').includes('mp4')) problems.push(`容器 ${media.format?.format_name} 不含 mp4`);
  if (frames.frames !== null && Math.abs(frames.frames - expected.totalFrames) > 1) {
    problems.push(`帧数 ${frames.frames} != ${expected.totalFrames}`);
  }
  return {
    ok: problems.length === 0, problems, media, frames: frames.frames,
    durationSec, sizeBytes: fs.statSync(filePath).size,
    color: media.video?.color ?? null,
  };
}

function summarizeTrace(stderrText, graphText) {
  const graphInputs = [...stderrText.matchAll(/\[graph \d+ input from stream [^\]]+\] w:(\d+) h:(\d+) pixfmt:([a-z0-9]+)/g)]
    .map((match) => ({ width: Number(match[1]), height: Number(match[2]), pixFmt: match[3] }));
  const autoInserted = [...stderrText.matchAll(/auto-inserting filter '([^']+)' between the filter '([^']+)' and the filter '([^']+)'/g)]
    .map((match) => ({ filter: match[1], from: match[2], to: match[3] }));
  const autoScaleCount = [...stderrText.matchAll(/auto_scale_\d+/g)].length;
  const hwdownloadFilters = [...graphText.matchAll(/hwdownload/g)].length;
  const hwuploadFilters = [...graphText.matchAll(/hwupload_cuda/g)].length;
  const scaleCudaCount = [...graphText.matchAll(/scale_cuda/g)].length;
  const overlayCudaCount = [...graphText.matchAll(/overlay_cuda/g)].length;
  const distinctPixFmts = [...new Set(graphInputs.map((item) => item.pixFmt))];
  return {
    graphInputs, autoInserted, autoScaleCount, hwdownloadFilters, hwuploadFilters,
    scaleCudaCount, overlayCudaCount, distinctPixFmts,
    graphBytes: graphText.length,
    // ffmpeg 无法隐式 hwdownload/hwupload：只在显式出现时才会回传主视频帧
    strictZeroCopy: hwdownloadFilters === 0,
  };
}

/**
 * 跑一条。返回的 elapsedMs 覆盖：构图 → 编码器探测/选择 → ffmpeg 全流程 → 产物校验。
 * trace=true 时额外收集 -v verbose 的 stderr 与滤镜图全文，并挑选关键帧存证。
 */
export async function renderOnce(options) {
  const manifest = options.manifest ?? loadManifest();
  const pipeline = options.pipeline ?? 'gpu';
  const outputPath = options.outPath ?? path.join(evidenceRoot(), 'renders', `${pipeline}-${Date.now()}.mp4`);
  await fsp.mkdir(path.dirname(outputPath), { recursive: true });
  const modules = await pipelineModulesPromise;

  const submittedAt = performance.now();
  const graph = pipeline === 'gpu'
    ? buildGpuPipeline(manifest, options.graphOptions ?? {})
    : buildCurrentPipeline(manifest, options.graphOptions ?? {});
  const filterGraph = graph.filters.join(';');
  // 生产同款：滤镜图落盘，避免 Windows 命令行长度上限（batch-renderer.ts:1393-1399）
  const scriptPath = path.join(path.dirname(outputPath), `.${path.basename(outputPath, '.mp4')}.filters.txt`);
  await fsp.writeFile(scriptPath, filterGraph, 'utf8');

  const stderrChunks = [];
  const args = [
    '-hide_banner', '-nostdin',
    ...(options.trace ? ['-v', 'verbose'] : ['-v', 'error']),
    ...graph.args,
    '-filter_complex_script', scriptPath,
    '-map', `[${graph.videoLabel}]`, '-map', `[${graph.audioLabel}]`,
    '-t', manifest.output.totalSec.toFixed(6),
    // GPU 链时间基已是 25/1；再给 -r 会在 cuda 帧上多插一层 fps 同步（实测 +9s），省掉。
    ...(pipeline === 'gpu' ? [] : ['-r', String(manifest.output.fps)]),
    // GPU 链的帧在显存里：不能给 -pix_fmt（会插 swscale，实测 null→auto_scale 直接失败）。
    // 输出的 sw_format 由 scale_cuda 的 format=yuv420p 决定，ffprobe 仍是 yuv420p。
    ...(pipeline === 'gpu' ? [] : ['-pix_fmt', 'yuv420p']),
    '-c:a', 'aac', '-ar', '48000', '-ac', '2',
    '-movflags', '+faststart', '-progress', 'pipe:1',
    '-f', 'mp4', '-y', outputPath,
  ];

  let encoder = 'unknown';
  try {
    encoder = await modules.runExportVideo(args, {
      timeoutMs: 30 * 60_000,
      onProgressSec: options.onProgressSec,
      onStderrChunk: (text) => { if (options.trace) stderrChunks.push(text); },
    });
  } catch (error) {
    await fsp.rm(scriptPath, { force: true });
    throw error;
  }
  const encodeDoneAt = performance.now();
  const verification = await verifyOutput(outputPath, manifest);
  const elapsedMs = performance.now() - submittedAt;
  const trace = options.trace ? summarizeTrace(stderrChunks.join(''), filterGraph) : null;
  if (options.keepScript !== true) await fsp.rm(scriptPath, { force: true });

  return {
    pipeline, outPath: outputPath, elapsedMs: Math.round(elapsedMs), encodeMs: Math.round(encodeDoneAt - submittedAt),
    encoder, verification, trace,
    inputs: graph.args.filter((item) => item === '-i').length,
    filters: graph.filters.length, graphBytes: filterGraph.length,
    readbacks: graph.readbacks ?? [], uploads: graph.uploads ?? [],
    ffmpegPath: resolveFfmpegPath(),
    at: new Date().toISOString(),
  };
}

function parseCli(argv) {
  const options = { pipeline: 'gpu', trace: false, outPath: null };
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (item === '--pipeline') options.pipeline = argv[++index];
    else if (item === '--out') options.outPath = argv[++index];
    else if (item === '--trace') options.trace = true;
  }
  return options;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cli = parseCli(process.argv.slice(2));
  const result = await renderOnce({ pipeline: cli.pipeline, outPath: cli.outPath ?? undefined, trace: cli.trace });
  const report = {
    pipeline: result.pipeline, encoder: result.encoder, elapsedMs: result.elapsedMs, encodeMs: result.encodeMs,
    inputs: result.inputs, filters: result.filters, verification: {
      ok: result.verification.ok, problems: result.verification.problems,
      frames: result.verification.frames, durationSec: result.verification.durationSec,
      sizeBytes: result.verification.sizeBytes, color: result.verification.color,
    },
    trace: result.trace, readbacks: result.readbacks, uploads: result.uploads,
    outPath: result.outPath, ffmpeg: result.ffmpegPath,
  };
  console.log(JSON.stringify(report, null, 2));
  if (!result.verification.ok) process.exitCode = 2;
}
