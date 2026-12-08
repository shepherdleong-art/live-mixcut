/**
 * 计时台：同一进程内连续跑 N 条，逐条记录「提交 → 产物校验通过」的墙钟时间，
 * 同时采样显存峰值 / GPU 占用 / 系统 CPU 占用。
 *
 * 冷/热口径（工单）：
 *   cold = 新进程里的第一条（含 nvenc 探活、滤镜初始化、原片首次读取）
 *   warm = 同进程的第二条及以后（原片已进 OS 文件缓存、编码器探活已缓存）
 *   ten  = 同进程连续 10 条
 * 说明：本机没有管理员工具可以强制清空 OS 文件缓存，冷启动口径已在报告里显式标注。
 */
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { evidenceRoot, cpuFacts, round } from './lib/util.mjs';
import { renderOnce, loadManifest } from './render.mjs';

const manifest = loadManifest();

function startSampler(command, args, parse) {
  const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const samples = [];
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString();
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const value = parse(line.trim());
      if (value) samples.push(value);
    }
  });
  child.stderr.on('data', () => {});
  return {
    samples,
    stop: () => new Promise((resolve) => {
      child.once('close', () => resolve());
      child.kill('SIGKILL');
      setTimeout(resolve, 1500);
    }),
  };
}

function startGpuSampler() {
  if (process.platform !== 'win32') return null;
  try {
    return startSampler('nvidia-smi', ['--query-gpu=memory.used,utilization.gpu', '--format=csv,noheader,nounits', '-lms', '200'], (line) => {
      const parts = line.split(',').map((item) => Number(item.trim()));
      if (parts.length < 2 || !Number.isFinite(parts[0])) return null;
      return { memoryMiB: parts[0], gpuUtil: Number.isFinite(parts[1]) ? parts[1] : null };
    });
  } catch {
    return null;
  }
}

function startCpuSampler() {
  if (process.platform !== 'win32') return null;
  try {
    const script = "while($true){ try { $v=(Get-Counter '\\Processor(_Total)\\% Processor Time' -ErrorAction Stop).CounterSamples[0].CookedValue; '{0:F1}' -f $v } catch { }; Start-Sleep -Milliseconds 300 }";
    return startSampler('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], (line) => {
      const value = Number(line);
      return Number.isFinite(value) ? value : null;
    });
  } catch {
    return null;
  }
}

function summarizeSamples(samples) {
  if (!samples || samples.length === 0) return null;
  const values = samples.map((item) => (typeof item === 'number' ? item : item.gpuUtil)).filter(Number.isFinite);
  const memory = samples.map((item) => (typeof item === 'number' ? null : item.memoryMiB)).filter(Number.isFinite);
  const average = (list) => (list.length ? round(list.reduce((a, b) => a + b, 0) / list.length, 1) : null);
  return { sampleCount: samples.length, gpuUtilAvg: average(values), gpuUtilMax: values.length ? Math.max(...values) : null, vramPeakMiB: memory.length ? Math.max(...memory) : null, vramAvgMiB: average(memory) };
}

function parseCli(argv) {
  const options = { pipeline: 'gpu', runs: 1, label: 'single', keepAll: false };
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (item === '--pipeline') options.pipeline = argv[++index];
    else if (item === '--runs') options.runs = Number(argv[++index]);
    else if (item === '--label') options.label = argv[++index];
  }
  return options;
}

const cli = parseCli(process.argv.slice(2));
const outputDir = path.join(evidenceRoot(), 'renders', `${cli.pipeline}-${cli.label}`);
fs.mkdirSync(outputDir, { recursive: true });

const gpuSampler = startGpuSampler();
const cpuSampler = startCpuSampler();
await new Promise((resolve) => setTimeout(resolve, 700));

const runs = [];
for (let index = 0; index < cli.runs; index += 1) {
  const outPath = path.join(outputDir, `run-${String(index + 1).padStart(2, '0')}.mp4`);
  const result = await renderOnce({ manifest, pipeline: cli.pipeline, outPath });
  const record = {
    index: index + 1, elapsedMs: result.elapsedMs, encodeMs: result.encodeMs, encoder: result.encoder,
    frames: result.verification.frames, durationSec: round(result.verification.durationSec, 3),
    sizeBytes: result.verification.sizeBytes, ok: result.verification.ok, problems: result.verification.problems,
    inputs: result.inputs, filters: result.filters,
  };
  runs.push(record);
  console.log(`[bench] ${cli.pipeline}/${cli.label} #${record.index}: ${record.elapsedMs} ms (encoder=${record.encoder} frames=${record.frames} ok=${record.ok})`);
  if (index < cli.runs - 1) fs.rmSync(outPath, { force: true });
}

const gpuSummary = summarizeSamples(gpuSampler?.samples);
const cpuSummary = summarizeSamples(cpuSampler?.samples);
await gpuSampler?.stop();
await cpuSampler?.stop();

const elapsed = runs.map((run) => run.elapsedMs);
const totalMs = elapsed.reduce((a, b) => a + b, 0);
const report = {
  schemaVersion: 'gpu-zero-copy-bench/1',
  measuredAt: new Date().toISOString(),
  pipeline: cli.pipeline, label: cli.label, runs: runs.length,
  machine: { ...cpuFacts(), gpu: process.env.GPU_ZC_GPU_NAME ?? 'NVIDIA GeForce RTX 3060 (12288 MiB, driver 610.47)' },
  cacheConditions: {
    cold: 'fresh process + first render (encoder probe, filter init, first read of sources)',
    warm: 'same process, later runs (OS file cache and encoder probe cache warm)',
    osFileCacheFlush: 'not attempted — no admin tool available to drop the Windows standby list',
  },
  items: runs,
  totals: {
    totalMs, averageMs: Math.round(totalMs / runs.length),
    minMs: Math.min(...elapsed), maxMs: Math.max(...elapsed),
    throughputX: round((manifest.output.totalSec * runs.length) / (totalMs / 1000), 2),
  },
  gpu: gpuSummary,
  cpu: cpuSummary ? { ...cpuSummary, note: '系统级 CPU 占用（Get-Counter Processor(_Total)），含 ffmpeg 之外的进程' } : null,
  outputs: outputDir,
  sample: { totalSec: manifest.output.totalSec, frames: manifest.output.totalFrames, clips: manifest.clips.length, fourK: manifest.clips.filter((clip) => clip.width === 3840).length, subtitles: manifest.subtitles.length, cues: manifest.bakedCues.length },
};
const reportPath = path.join(evidenceRoot(), 'bench', `${cli.pipeline}-${cli.label}.json`);
fs.mkdirSync(path.dirname(reportPath), { recursive: true });
fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
console.log(`[bench] 写入 ${reportPath}`);
console.log(`[bench] totals: ${JSON.stringify(report.totals)}`);
console.log(`[bench] gpu: ${JSON.stringify(gpuSummary)} cpu: ${JSON.stringify(cpuSummary)}`);
