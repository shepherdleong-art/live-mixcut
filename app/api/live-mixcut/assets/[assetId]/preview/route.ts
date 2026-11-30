import { NextRequest, NextResponse } from 'next/server';
import fs from 'node:fs';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import { resolveVerifiedProjectAssetMedia, projectAssetMimeType } from '@/lib/live-mixcut/project-asset-media';
import { projectAssetMediaResponse } from '@/lib/live-mixcut/project-asset-media-response';
import { isBrowserPlayableMedia } from '@/lib/live-mixcut/asset-preview-proxy';
import { getPreviewProxyRow, readableProxyIdentity, readLegacyPreviewProxy } from '@/lib/live-mixcut/preview-proxy/store';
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
 * - 需要兼容转码时只读取已就绪的批次预览代理；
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
    const originalRequested = request.nextUrl.searchParams.get('original') === '1';
    const identity = originalRequested ? null : readableProxyIdentity(registered);
    if (registered && identity) {
      return projectAssetMediaResponse(
        request,
        registered.proxyPath,
        'video/mp4',
        { 'X-Preview-Source': 'proxy', 'X-Preview-Proxy-Status': 'ready' },
        identity,
      );
    }

    // 原片离线时不要退回完整核验（会改写来源健康、读盘）：只有代理可用才继续。
    const online = listAssetSources(getDb(), assetId).some(source => {
      try {
        const stat = fs.lstatSync(resolveSourceFilePath(source.locationJson));
        return stat.isFile() && !stat.isSymbolicLink();
      } catch {
        return false;
      }
    });
    if (!online) {
      return NextResponse.json(
        { error: 'asset_offline', code: 'conflict', message: originalRequested ? '原片离线' : '原片离线，且没有可用的预览代理' },
        { status: 503, headers: BATCH_NO_STORE_HEADERS },
      );
    }

    const media = await resolveVerifiedProjectAssetMedia(getDb(), projectId, assetId, { fast: true });
    if (originalRequested) {
      return projectAssetMediaResponse(request, media.filePath, projectAssetMimeType(media.filePath),
        { 'X-Preview-Source': 'original' }, media.fileIdentity);
    }
    const legacy = readLegacyPreviewProxy(assetId, media.fingerprint);
    if (legacy) {
      return projectAssetMediaResponse(request, legacy.path, 'video/mp4',
        { 'X-Preview-Source': 'proxy', 'X-Preview-Proxy-Status': 'ready' }, legacy.identity);
    }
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

    const status = registered?.status === 'ready' ? 'pending' : registered?.status ?? 'pending';
    return NextResponse.json(
      {
        error: 'asset_preview_proxy_unavailable',
        code: 'conflict',
        message: registered?.failureReason ?? (registered ? '预览代理尚未就绪' : '原片无法直接播放，请先生成预览代理'),
      },
      {
        status: 503,
        headers: {
          ...BATCH_NO_STORE_HEADERS,
          'X-Preview-Source': 'original',
          'X-Preview-Proxy-Status': status,
        },
      },
    );
  } catch (error) {
    return batchRouteErrorResponse(error, 'asset_preview_failed', '素材预览失败');
  }
}
