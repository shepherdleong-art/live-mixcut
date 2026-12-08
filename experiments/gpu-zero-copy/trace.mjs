/**
 * 帧驻留取证：分别用 -v verbose 跑一遍两条管线，落盘完整滤镜图与 stderr，
 * 并输出「逐阶段像素格式/设备」表、透明贴图上传清单、主视频帧回传清单。
 *
 * 判据（与工单一致）：
 *   - 每个裁剪输入的 [graph N input ...] pixfmt 必须是 cuda 才算硬解；
 *   - ffmpeg 不会隐式 hwdownload/hwupload，因此滤镜图里 hwdownload 计数 = 0 即「主视频帧全程不回传」；
 *   - 出现 hwdownload 的位置与代价单独列表。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { evidenceRoot } from './lib/util.mjs';
import { renderOnce, loadManifest } from './render.mjs';

const manifest = loadManifest();
const outDir = path.join(evidenceRoot(), 'trace');
fs.mkdirSync(outDir, { recursive: true });

const results = {};
for (const pipeline of ['current', 'gpu']) {
  const result = await renderOnce({
    manifest, pipeline, trace: true,
    outPath: path.join(evidenceRoot(), 'renders', `trace-${pipeline}.mp4`),
  });
  results[pipeline] = result;
  console.log(`[trace] ${pipeline}: ${result.elapsedMs}ms encoder=${result.encoder} frames=${result.verification.frames}`);
  console.log(`[trace]   distinctPixFmts=${JSON.stringify(result.trace.distinctPixFmts)} hwdownload=${result.trace.hwdownloadFilters} hwupload=${result.trace.hwuploadFilters} scale_cuda=${result.trace.scaleCudaCount} overlay_cuda=${result.trace.overlayCudaCount}`);
}

const uploadSummary = {};
for (const pipeline of ['gpu', 'current']) {
  const uploads = results[pipeline].uploads ?? [];
  const byKind = new Map();
  for (const item of uploads) {
    const entry = byKind.get(item.kind) ?? { kind: item.kind, count: 0, bytes: 0, uploads: 0, notes: new Set() };
    entry.count += 1;
    entry.bytes += item.bytes;
    entry.uploads += item.uploads;
    entry.notes.add(item.note);
    byKind.set(item.kind, entry);
  }
  uploadSummary[pipeline] = [...byKind.values()].map((entry) => ({
    kind: entry.kind, layers: entry.count, uploadOperations: entry.uploads,
    bytes: entry.bytes, bytesMiB: Math.round(entry.bytes / 1024 / 1024 * 10) / 10,
    sampleNotes: [...entry.notes].slice(0, 2),
  }));
}

const readbackSummary = (results.gpu.readbacks ?? []).map((item) => ({
  ...item, bytesTotal: item.bytesPerFrame * item.frames,
  mibTotal: Math.round(item.bytesPerFrame * item.frames / 1024 / 1024 * 10) / 10,
}));

const report = {
  schemaVersion: 'gpu-zero-copy-trace/1',
  measuredAt: new Date().toISOString(),
  pipelines: Object.fromEntries(Object.entries(results).map(([pipeline, result]) => [pipeline, {
    encoder: result.encoder,
    elapsedMs: result.elapsedMs,
    frames: result.verification.frames,
    inputs: result.inputs,
    filters: result.filters,
    graphBytes: result.graphBytes,
    trace: result.trace,
    outPath: result.outPath,
  }])),
  stageTable: [
    { stage: '解码输入（裁剪段）', expect: 'pixfmt:cuda（GPU 链）', evidence: `distinctPixFmts=${JSON.stringify(results.gpu.trace.distinctPixFmts)}` },
    { stage: '缩放/裁切', expect: 'scale_cuda（无 auto_scale 插入）', evidence: `scale_cuda×${results.gpu.trace.scaleCudaCount}` },
    { stage: '旋转', expect: '无 transpose_cuda → hwdownload+transpose+hwupload_cuda', evidence: `hwdownload×${results.gpu.trace.hwdownloadFilters}（含 LUT 段）` },
    { stage: 'LUT', expect: '无 GPU lut3d → hwdownload→lut3d→setparams→format→hwupload_cuda', evidence: '见 readbacks' },
    { stage: '字幕/包装叠加', expect: 'overlay_cuda（透明贴图 hwupload_cuda）', evidence: `overlay_cuda×${results.gpu.trace.overlayCudaCount}, hwupload_cuda×${results.gpu.trace.hwuploadFilters}` },
    { stage: '编码输入', expect: 'h264_nvenc 直接吃 cuda 帧，无 -pix_fmt', evidence: `encoder=${results.gpu.encoder}` },
    { stage: '音频', expect: 'CPU：atrim/atempo/adelay/amix/volume → AAC 48k', evidence: '两条管线共用同一音频链' },
  ],
  uploads: uploadSummary,
  readbacks: readbackSummary,
  readbacksTotalMiB: Math.round(readbackSummary.reduce((sum, item) => sum + item.mibTotal, 0) * 10) / 10,
  zeroCopyVerdict: {
    gpu: results.gpu.trace.hwdownloadFilters === 0
      ? '主视频帧全程未显式回传（严格零拷贝）'
      : `主视频帧在 ${results.gpu.trace.hwdownloadFilters} 处显式回传（旋转段 + LUT 段），其余段零拷贝`,
    current: '现行管线是 CPU 帧链路：解码/缩放/合成全在内存，只有编码在 GPU',
  },
};
fs.writeFileSync(path.join(outDir, 'trace.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
console.log(`\n[trace] 写出 ${path.join(outDir, 'trace.json')}`);
console.log(JSON.stringify({ uploads: uploadSummary.gpu, readbacks: readbackSummary.map((item) => `${item.key}:${item.where}:${item.frames}帧:${item.mibTotal}MiB`), readbacksTotalMiB: report.readbacksTotalMiB, zeroCopyVerdict: report.zeroCopyVerdict }, null, 2));
