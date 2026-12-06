import { NextRequest } from 'next/server';
import { getDb } from '@/lib/db';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { assertFormulaApiReady } from '@/lib/live-mixcut/formula/runtime-readiness';
import { resolveFormulaPreviewMedia } from '@/lib/live-mixcut/formula/preview';
import { projectAssetMediaResponse } from '@/lib/live-mixcut/project-asset-media-response';
import { batchRouteErrorResponse } from '@/app/api/live-mixcut/batches/response';
import { resolveFormulaPreviewVoiceTrack } from '@/lib/live-mixcut/formula/preview-voice-track';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function GET(request: NextRequest, route: { params: Promise<{ id: string; planId: string }> }) {
  try {
    const { id, planId } = await route.params;
    const query = request.nextUrl.searchParams;
    const projectId = query.get('projectId');
    if (!projectId) throw new BatchDomainError('invalid_input', '缺少项目');
    await assertFormulaApiReady();
    if (query.get('kind') === 'voice') {
      const outputVersionId = query.get('outputVersionId');
      if (!outputVersionId) throw new BatchDomainError('invalid_input', '缺少成片版本');
      const media = await resolveFormulaPreviewVoiceTrack({
        db: getDb(), projectId, batchId: id, planId, outputVersionId,
        signal: request.signal, expectedHash: query.get('voiceHash'),
      });
      return projectAssetMediaResponse(request, media.absolutePath, media.mimeType, {
        'X-Preview-Voice-Track': media.cacheHit ? 'cached' : 'generated',
        'X-Preview-Voice-Hash': media.contentHash,
        'X-Preview-Voice-Generation-Ms': String(media.generationMs),
      }, media.identity);
    }
    const media = await resolveFormulaPreviewMedia(getDb(), projectId, id, planId, query.get('selectionStageId') ?? '',
      query.get('timelineStageId') ?? '', query.get('kind') ?? '', query.get('mediaId') ?? '', request.signal,
      { outputVersionId: query.get('outputVersionId') ?? '', sourceFingerprint: query.get('sourceFingerprint') ?? '' },
      query.get('preferProxy') === '1');
    const headers: Record<string, string> = {};
    if (query.get('kind') === 'video') headers['X-Preview-Source'] = 'previewSource' in media ? 'proxy' : 'original';
    return projectAssetMediaResponse(request, media.absolutePath, media.mimeType, headers, media.identity);
  } catch (error) { return batchRouteErrorResponse(error, 'formula_preview_media_failed', '预览文件无法读取，请检查素材'); }
}
