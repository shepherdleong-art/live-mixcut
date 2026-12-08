/**
 * 抽帧与拼图：只用于人工/执行者回看画面证据（不进生产链路）。
 *
 * 复用仓库自带的 `ffmpeg-static`，原片只读。
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXPERIMENT_DIR = path.resolve(fileURLToPath(new URL('..', import.meta.url)), '..');
const FFMPEG = path.join(EXPERIMENT_DIR, '..', 'node_modules', 'ffmpeg-static', 'ffmpeg.exe');

function ffmpegPath() {
  if (!fs.existsSync(FFMPEG)) throw new Error(`未找到 ffmpeg-static：${FFMPEG}`);
  return FFMPEG;
}

export function extractFrame(filePath, atSec, outPath, width = 640) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  execFileSync(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-ss', String(atSec), '-i', filePath,
    '-frames:v', '1', '-vf', `scale=${width}:-1`, '-q:v', '4', '-y', outPath], { windowsHide: true });
  return outPath;
}

/**
 * 把若干张图按网格排成联系表。实拍素材多为竖屏 9:16，所以格子也是竖的。
 * @param {{image: string, label?: string}[]} items
 */
export function contactSheet(items, outPath, columns = 3, cell = { width: 380, height: 680 }) {
  const rows = Math.ceil(items.length / columns);
  const inputs = items.flatMap(item => ['-i', item.image]);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const scaled = items.map((_, index) => `[${index}:v]scale=${cell.width}:${cell.height}:force_original_aspect_ratio=decrease,`
    + `setsar=1,format=rgb24,pad=${cell.width}:${cell.height}:(ow-iw)/2:(oh-ih)/2:color=black[v${index}]`);
  const layout = [];
  for (let index = 0; index < items.length; index += 1) {
    const column = index % columns;
    const row = Math.floor(index / columns);
    layout.push(`${column * cell.width}_${row * cell.height}`);
  }
  const labels = items.map((_, index) => `[v${index}]`).join('');
  const filter = [
    ...scaled,
    `${labels}xstack=inputs=${items.length}:layout=${layout.join('|')}:fill=black[out]`,
  ].join(';');
  execFileSync(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', ...inputs,
    '-filter_complex', filter, '-map', '[out]', '-frames:v', '1', '-y', outPath], { windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
  return { path: outPath, columns, rows };
}
