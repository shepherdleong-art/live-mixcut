/**
 * 浏览器预览衍生物的兼容入口。
 *
 * 历史实现把 `<base>.preview.mp4` 写在原片旁边；票 05 起统一改走受控缓存
 * （dataRoot()/storage/live-mixcut/cache/previews），绝不写原片目录。
 * 新素材预览接口直接使用 asset-preview-proxy；这里仅为旧预览路由保留
 * 「数字不兼容时返回可播放副本，失败回退原片」的兼容语义。
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { probeVideoMedia } from './ffmpeg.ts';
import { ensureAssetPreviewProxy, isBrowserPlayableMedia } from './live-mixcut/asset-preview-proxy.ts';
import { projectAssetFileIdentity } from './live-mixcut/project-asset-media.ts';

const inflight = new Map<string, Promise<string>>();

/**
 * 返回可供浏览器播放的文件路径：原件安全→原件；受控缓存代理已存在或
 * 可生成→代理；否则回退原件，保持旧调用方不中断。
 */
export function ensureBrowserPreview(videoPath: string): Promise<string> {
  const existing = inflight.get(videoPath);
  if (existing) return existing;
  const task = doEnsureBrowserPreview(videoPath).finally(() => {
    inflight.delete(videoPath);
  });
  inflight.set(videoPath, task);
  return task;
}

async function doEnsureBrowserPreview(videoPath: string): Promise<string> {
  try {
    const probe = await probeVideoMedia(videoPath);
    if (isBrowserPlayableMedia(probe, videoPath)) return videoPath;
    // 探测失败（损坏/截断的文件）不折腾转码，直接回退原件。
    if (probe.errorMessage || !probe.width || !probe.height) return videoPath;

    const stat = fs.lstatSync(videoPath);
    if (!stat.isFile() || stat.isSymbolicLink()) return videoPath;
    const fileIdentity = projectAssetFileIdentity(stat);
    const pathHash = createHash('sha256').update(path.resolve(videoPath)).digest('hex').slice(0, 16);
    // 兼容入口没有素材指纹：用路径 + 稳定文件身份派生缓存键。文件大小/
    // 时间/设备/inode 任一变化都会换新键，不会复用旧内容的代理。
    const fingerprint = createHash('sha256')
      .update(`${pathHash}\0${fileIdentity.dev}\0${fileIdentity.ino}\0${fileIdentity.size}\0${fileIdentity.mtimeMs}`)
      .digest('hex');

    const result = await ensureAssetPreviewProxy({
      assetId: `legacy-preview-${pathHash}`,
      fingerprint,
      sourceFilePath: videoPath,
      fileIdentity,
      probe,
    });
    return result.status === 'ready' && result.absolutePath ? result.absolutePath : videoPath;
  } catch (error) {
    console.warn(
      `[video-browser-preview] 受控预览代理生成失败，回退原件：${path.basename(videoPath)}：`,
      error instanceof Error ? error.message : error,
    );
    return videoPath;
  }
}
