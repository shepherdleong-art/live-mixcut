import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { probeVideoMedia } from '../ffmpeg.ts';
import { FINAL_EDIT_INTRO_DURATION_US } from './render-contract.ts';
import type { FinalEditPackagingConfig } from './packaging-vars.ts';
import { composeCoverJpg } from './cover-compose.ts';
import { materializePackagingStaticAssets } from './packaging-static-render.ts';
import { buildPackagingOverlayCompositeArgs } from './packaging-overlay-filter.ts';
import { runExportVideo, type ExportEncoder } from './export-video-encoder.ts';

const COVER_SEC = FINAL_EDIT_INTRO_DURATION_US / 1e6;

/**
 * 包装封面的临时文件必须和正式封面同目录（rename 不能跨卷），但名字必须够短：
 * 渲染目录本身已经很长，若在封面文件名后面再叠 pid/时间戳/后缀，Windows 上
 * MAX_PATH 会被 sharp 自己写的 `.tmp.<pid>.<rand>` 中间文件顶破，报 ENOENT。
 */
function packagedCoverTempPath(coverPath: string): string {
  return path.join(path.dirname(coverPath), `.pack-${randomUUID().slice(0, 8)}.jpg`);
}

async function composePackagedCover(coverPath: string, coverOverlayPath: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const metadata = await sharp(coverPath).metadata();
  if (!metadata.width || !metadata.height) throw new Error('封面底图尺寸无效');
  const packagedCover = packagedCoverTempPath(coverPath);
  try {
    await composeCoverJpg({
      coverSourcePath: coverPath,
      output: { width: metadata.width, height: metadata.height },
      overlays: [coverOverlayPath],
      jpgPath: packagedCover,
    });
    signal?.throwIfAborted();
    await fs.rename(packagedCover, coverPath);
  } finally {
    await fs.unlink(packagedCover).catch(() => undefined);
  }
}

/** Compose a prepared transparent cover layer onto an existing JPG. */
export async function composePackagingCoverFromLayer(input: {
  coverPath: string;
  coverPngPath: string;
  width: number;
  height: number;
  signal?: AbortSignal;
}): Promise<void> {
  input.signal?.throwIfAborted();
  const packagedCover = packagedCoverTempPath(input.coverPath);
  try {
    await composeCoverJpg({
      coverSourcePath: input.coverPath,
      output: { width: input.width, height: input.height },
      overlays: [input.coverPngPath],
      jpgPath: packagedCover,
    });
    input.signal?.throwIfAborted();
    await fs.rename(packagedCover, input.coverPath);
  } finally {
    await fs.unlink(packagedCover).catch(() => undefined);
  }
}

/** 独立封面：只生成一张透明封面贴图并合成 JPG，不创建任何临时视频。 */
export async function renderStaticCoverPackaging(input: {
  coverPath: string;
  config: FinalEditPackagingConfig;
  width: number;
  height: number;
  fps: number;
  signal?: AbortSignal;
}): Promise<void> {
  if (!input.config.enabled) return;
  const signal = input.signal ?? new AbortController().signal;
  const assets = await materializePackagingStaticAssets({
    config: input.config, coverPath: input.coverPath, totalSec: COVER_SEC, coverSec: COVER_SEC,
    width: input.width, height: input.height, fps: input.fps, signal, coverOnly: true,
  });
  await composePackagedCover(input.coverPath, assets.coverPngPath, signal);
}

/** Render into the caller's private job directory; publishing and lineage remain the caller's responsibility. */
export async function renderVideoPackaging(input: {
  videoPath: string; coverPath: string; config: FinalEditPackagingConfig; totalSec: number;
  staticCover?: boolean;
  signal?: AbortSignal; onProgress?: (value: number) => void;
}): Promise<{ encoder: ExportEncoder | null; cacheHit: boolean | null }> {
  if (!input.config.enabled) return { encoder: null, cacheHit: null };
  const signal = input.signal ?? new AbortController().signal;
  signal.throwIfAborted();
  const media = await probeVideoMedia(input.videoPath, { signal });
  if (media.errorMessage || media.width <= 0 || media.height <= 0 || media.fps <= 0) {
    throw new Error('包装导出无法读取视频规格');
  }
  if (input.staticCover) {
    await renderStaticCoverPackaging({
      coverPath: input.coverPath, config: input.config, width: media.width, height: media.height,
      fps: Math.max(1, Math.round(media.fps)), signal,
    });
    return { encoder: null, cacheHit: null };
  }
  const assets = await materializePackagingStaticAssets({
    config: input.config, coverPath: input.coverPath, totalSec: input.totalSec, coverSec: COVER_SEC,
    width: media.width, height: media.height, fps: Math.max(1, Math.round(media.fps)), signal,
  });
  const jobDir = path.dirname(input.videoPath);
  const output = path.join(jobDir, `.packaged-${process.pid}-${Date.now()}.mp4`);
  try {
    const args = buildPackagingOverlayCompositeArgs({
      videoPath: input.videoPath,
      outputPath: output,
      coverPngPath: assets.coverPngPath,
      coverSec: COVER_SEC,
      totalSec: input.totalSec,
      fps: Math.max(1, Math.round(media.fps)),
      cues: assets.cues,
      includeEncoder: false,
    });
    const encoder = await runExportVideo(args, { signal, timeoutMs: 10 * 60_000, onProgressSec: input.onProgress && ((seconds) => {
      input.onProgress?.(Math.min(1, Math.max(0, seconds / Math.max(0.001, input.totalSec))));
    }) });
    signal.throwIfAborted();
    await fs.rename(output, input.videoPath);
    await composePackagedCover(input.coverPath, assets.coverPngPath, signal);
    return { encoder, cacheHit: assets.cacheHit };
  } finally {
    await fs.unlink(output).catch(() => undefined);
  }
}
