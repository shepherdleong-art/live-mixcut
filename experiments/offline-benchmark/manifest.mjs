#!/usr/bin/env node
/**
 * 24 条固定样本清单：ffprobe 实测时长/分辨率/帧率/编码/音轨 + 内容指纹。
 *
 * 只读原片。产物写到 `outputs/verification/01-offline-benchmark/manifest.json`（gitignore）。
 *
 * 用法：
 *   node experiments/offline-benchmark/manifest.mjs            # 生成/覆盖清单
 *   node experiments/offline-benchmark/manifest.mjs --json     # 只打印到 stdout
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { FFPROBE, FFMPEG, OUTPUT_DIR } from './lib/paths.mjs';
import { assertWritable } from './lib/guard.mjs';
import { contentFingerprint, probeVideo } from './lib/media.mjs';
import { LISTED_TOTAL_SEC, SAMPLES, samplePath } from './lib/samples.mjs';

function version(command) {
  try {
    const output = execFileSync(command, ['-version'], { encoding: 'utf8', windowsHide: true });
    return output.split('\n')[0].trim();
  } catch (error) {
    return `不可用：${error instanceof Error ? error.message : String(error)}`;
  }
}

function round(value, digits = 3) {
  return Number.isFinite(value) ? Number(value.toFixed(digits)) : null;
}

/** 生成清单对象（不落盘）。 */
export function buildManifest() {
  const samples = SAMPLES.map(sample => {
    const file = samplePath(sample);
    const exists = fs.existsSync(file);
    const probe = exists ? probeVideo(file) : null;
    const fingerprint = exists ? contentFingerprint(file) : null;
    const measuredSec = probe ? probe.durationSec : null;
    return {
      id: sample.id,
      group: sample.group,
      groupLabel: sample.groupLabel,
      fileName: sample.fileName,
      filePath: file,
      exists,
      focus: sample.focus,
      plannedLine: sample.plannedLine,
      speechExpected: sample.speechExpected,
      commandExpected: sample.commandExpected,
      listed: {
        sizeMib: sample.listedSizeMib,
        durationSec: sample.listedDurationSec,
        spec: sample.listedSpec,
        audio: sample.listedAudio,
      },
      measured: probe ? {
        durationSec: round(measuredSec),
        containerDurationSec: round((probe.containerDurationUs ?? 0) / 1_000_000),
        videoDurationSec: round((probe.videoDurationUs ?? 0) / 1_000_000),
        audioDurationSec: probe.audioDurationUs == null ? null : round(probe.audioDurationUs / 1_000_000),
        sizeBytes: probe.sizeBytes,
        sizeMib: round(probe.sizeBytes / 1024 / 1024, 3),
        width: probe.width,
        height: probe.height,
        fps: round(probe.fps, 4),
        fpsRaw: probe.fpsRaw,
        videoCodec: probe.videoCodec,
        pixFmt: probe.pixFmt,
        bitrate: probe.bitrate,
        rotation: probe.rotation,
        hasAudio: probe.hasAudio,
        audioStreams: probe.audio,
        probeError: probe.probeError,
      } : null,
      deltas: probe ? {
        durationSec: round((measuredSec ?? 0) - sample.listedDurationSec),
        sizeMib: round(probe.sizeBytes / 1024 / 1024 - sample.listedSizeMib, 3),
      } : null,
      fingerprint,
    };
  });

  const missing = samples.filter(sample => !sample.exists).map(sample => sample.id);
  const measuredTotalSec = round(samples.reduce((sum, sample) => sum + (sample.measured?.durationSec ?? 0), 0));
  const durationDeltas = samples.filter(sample => sample.deltas).map(sample => sample.deltas.durationSec);
  const maxAbsDelta = durationDeltas.length ? Math.max(...durationDeltas.map(Math.abs)) : null;

  return {
    version: 'offline-benchmark-manifest/1',
    generatedAt: new Date().toISOString(),
    environment: {
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      cpus: os.cpus().length,
      cpuModel: os.cpus()[0]?.model ?? null,
      totalMemoryMiB: Math.round(os.totalmem() / 1024 / 1024),
      ffmpeg: version(FFMPEG),
      ffprobe: version(FFPROBE),
    },
    /** 采样参数与「表列 vs 实测」口径说明。 */
    method: {
      durationSource: 'ffprobe 容器时长（format.duration）与视频流时长分别记录；表列时长对照容器时长',
      fingerprint: 'sha256(原片前 8 MiB 字节 + 文件字节数)',
      readOnly: '原片目录全程只读；本脚本只做 ffprobe 与读取，不写、不复制、不移动、不改名',
    },
    totals: {
      sampleCount: SAMPLES.length,
      presentCount: SAMPLES.length - missing.length,
      missing,
      listedTotalSec: LISTED_TOTAL_SEC,
      measuredTotalSec,
      deltaSec: measuredTotalSec == null ? null : round(measuredTotalSec - LISTED_TOTAL_SEC),
      maxAbsDurationDeltaSec: round(maxAbsDelta),
      durationMismatchSampleCount: durationDeltas.filter(delta => Math.abs(delta) >= 0.05).length,
    },
    samples,
  };
}

/** 写入 `outputs/.../manifest.json`。 */
export function writeManifest(manifest) {
  const target = assertWritable(path.join(OUTPUT_DIR, 'manifest.json'));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return target;
}

const invokedDirectly = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) {
  const manifest = buildManifest();
  if (process.argv.slice(2).includes('--json')) {
    process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
  } else {
    const target = writeManifest(manifest);
    console.log(`清单已写入 ${target}`);
    console.log(`样本 ${manifest.totals.presentCount}/${manifest.totals.sampleCount} 条存在；表列 ${manifest.totals.listedTotalSec}s，实测 ${manifest.totals.measuredTotalSec}s，差 ${manifest.totals.deltaSec}s`);
    if (manifest.totals.missing.length) console.log(`缺测样本：${manifest.totals.missing.join(', ')}`);
  }
}
