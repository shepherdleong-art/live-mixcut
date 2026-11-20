import { NextRequest, NextResponse } from 'next/server';
import fs from 'node:fs';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import { resolveVerifiedProjectAssetMedia, projectAssetMimeType } from '@/lib/live-mixcut/project-asset-media';
import { projectAssetMediaResponse } from '@/lib/live-mixcut/project-asset-media-response';
import {
  ensureAssetPreviewProxy,
  isBrowserPlayableMedia,
} from '@/lib/live-mixcut/asset-preview-proxy';
import { getPreviewProxyRow, isProxyReadable } from '@/lib/live-mixcut/preview-proxy/store';
import { listAssetSources, resolveSourceFilePath } from '@/lib/live-mixcut/media-catalog';
import { probeVideoMedia } from '@/lib/ffmpeg';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../batches/response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 项目素材原片预览：只接受 projectId + assetId。
 *
 * - 一个来源会先用身份缓存快速核验（身份未变不重复整文件哈希）；
 * - 浏览器可直放的原片继续按 Range 读取原片；
 * - 需要兼容转码时生成/复用受控缓存代理，代理绝不写入原片目录；
 * - 代理失败不会把健康原片标成离线，也不冒充可正式生成的来源。
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ assetId: string }> },
) {
  const { assetId } = await context.params;
  const projectId = request.nextUrl.searchParams.get('projectId');
  if (!projectId) {
    return NextResponse.json({ error: 'missing_project_id', message: '缺少 projectId 参数' }, {
      status: 400,
      headers: BATCH_NO_STORE_HEADERS,
    });
  }
  try {
    await assertBatchApiReady();

    // 批次预览代理优先：已登记的代理即使原片离线也能播放。
    // 这里只读登记与文件本身，不探测原片、不算指纹。
    const registered = getPreviewProxyRow(getDb(), projectId, assetId);
    if (registered && isProxyReadable(registered)) {
      return projectAssetMediaResponse(
        request,
        registered.proxyPath,
        'video/mp4',
        { 'X-Preview-Source': 'proxy', 'X-Preview-Proxy-Status': 'ready' },
      );
    }

    // 原片离线时不要退回完整核验（会改写来源健康、读盘）：只有代理可用才继续。
    const online = listAssetSources(getDb(), assetId).some(source => {
      if (source.sourceKind !== 'linked' && source.sourceKind !== 'managed') return false;
      try {
        const stat = fs.lstatSync(resolveSourceFilePath(source.locationJson));
        return stat.isFile() && !stat.isSymbolicLink();
      } catch {
        return false;
      }
    });
    if (!online) {
      return NextResponse.json(
        { error: 'asset_offline', code: 'conflict', message: '原片离线，且没有可用的预览代理' },
        { status: 503, headers: BATCH_NO_STORE_HEADERS },
      );
    }

    const media = await resolveVerifiedProjectAssetMedia(getDb(), projectId, assetId, { fast: true });
    const mimeType = projectAssetMimeType(media.filePath);
    // 代理判定需要编码/像素格式；严格核验已返回探测结果，快速路径可能只从
    // 素材记录还原了时长和尺寸，此时补一次只读元数据探测（不读完整文件）。
    const probe = media.media.videoCodec ? media.media : await probeVideoMedia(media.filePath);

    if (!mimeType.startsWith('video/') || isBrowserPlayableMedia(probe, media.filePath)) {
      return projectAssetMediaResponse(
        request,
        media.filePath,
        mimeType,
        { 'X-Preview-Source': 'original', 'X-Preview-Proxy-Status': 'not_needed' },
        media.fileIdentity,
      );
    }

    const proxy = await ensureAssetPreviewProxy({
      assetId,
      fingerprint: media.fingerprint,
      sourceFilePath: media.filePath,
      fileIdentity: media.fileIdentity,
      probe,
    }, { signal: request.signal });

    if (proxy.status === 'ready' && proxy.absolutePath) {
      return projectAssetMediaResponse(
        request,
        proxy.absolutePath,
        'video/mp4',
        { 'X-Preview-Source': 'proxy', 'X-Preview-Proxy-Status': 'ready' },
      );
    }

    // 原片本身不可直放且代理未就绪：明确失败，不返回一个浏览器打不开的
    // 原片冒充成功。原片健康状态由来源核验维护，这里不改写。
    return NextResponse.json(
      {
        error: 'asset_preview_proxy_unavailable',
        code: 'conflict',
        message: proxy.message ?? '原片无法直接播放，预览代理暂不可用；正式素材与原片仍保留',
      },
      {
        status: 503,
        headers: {
          ...BATCH_NO_STORE_HEADERS,
          'X-Preview-Source': 'original',
          'X-Preview-Proxy-Status': 'failed',
        },
      },
    );
  } catch (error) {
    return batchRouteErrorResponse(error, 'asset_preview_failed', '素材预览失败');
  }
}
