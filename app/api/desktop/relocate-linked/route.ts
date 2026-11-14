import type Database from 'better-sqlite3';
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { DESKTOP_NO_STORE_HEADERS, isDesktopRequestAuthorized } from '@/lib/desktop-request-auth';
import {
  BodyTooLargeError,
  parseDesktopAbsolutePath,
  readBoundedDesktopJson,
} from '@/lib/desktop-request-body';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import { relocateLinkedSource } from '@/lib/live-mixcut/media-catalog';
import { assertFormulaApiReady } from '@/lib/live-mixcut/formula/runtime-readiness';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../live-mixcut/batches/response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 单条重新定位只含少量 ID 和一条路径，64 KiB 足够且能挡住误放大的请求体。 */
const MAX_BODY_BYTES = 64 * 1024;

interface RelocateLinkedRequest {
  projectId: string;
  assetId: string;
  sourceId: string;
  filePath: string;
}

function parseRelocateRequest(value: unknown): RelocateLinkedRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BatchDomainError('invalid_input', '请求体格式不正确');
  }
  const input = value as Record<string, unknown>;
  const required = (field: 'projectId' | 'assetId' | 'sourceId'): string => {
    const raw = input[field];
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (!value) throw new BatchDomainError('invalid_input', `缺少 ${field}`);
    if (value.length > 256) throw new BatchDomainError('invalid_input', `${field} 无效`);
    return value;
  };
  return {
    projectId: required('projectId'),
    assetId: required('assetId'),
    sourceId: required('sourceId'),
    filePath: parseDesktopAbsolutePath(input.filePath),
  };
}

/**
 * 桌面主进程 fetch 是服务端请求，通常没有 Origin；若带了 Origin（例如被浏览器
 * 误触发），必须与回环服务同源，避免跨站页面借任何可用凭证调用本接口。
 */
function isSameOriginRequest(request: NextRequest): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try {
    return new URL(origin).origin === request.nextUrl.origin;
  } catch {
    return false;
  }
}

/** 把底层文件错误收敛成可照做的中文原因，不向渲染进程回显绝对路径。 */
function normalizeRelocateError(error: unknown): unknown {
  if (error instanceof BatchDomainError || error instanceof BodyTooLargeError) return error;
  const message = error instanceof Error ? error.message : '';
  if (message.includes('不存在')) return new BatchDomainError('not_found', '素材或原片来源不存在');
  if (message.includes('普通文件')) {
    return new BatchDomainError('invalid_input', '只能使用本机普通文件，不能使用符号链接或文件夹');
  }
  if (message.includes('仅支持') || message.includes('容器')) {
    return new BatchDomainError('invalid_input', '仅支持 MP4、MOV、AVI、WebM 视频文件');
  }
  if (message.includes('媒体信息') || message.includes('文件为空')) {
    return new BatchDomainError('invalid_input', '无法读取视频容器或媒体信息，请确认文件未损坏');
  }
  if (message.includes('变化') || message.includes('内容') || message.includes('一致')) {
    return new BatchDomainError('conflict', '新位置文件内容与素材不一致，不能静默替换；如需使用新内容请登记为新素材');
  }
  return error;
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isDesktopRequestAuthorized(request) || !isSameOriginRequest(request)) {
    return NextResponse.json(
      { error: 'desktop_relocate_linked_denied', message: '只有桌面主进程可以重新定位本机原片' },
      { status: 403, headers: DESKTOP_NO_STORE_HEADERS },
    );
  }

  let input: RelocateLinkedRequest;
  try {
    input = parseRelocateRequest(await readBoundedDesktopJson(request, MAX_BODY_BYTES));
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      return NextResponse.json(
        { error: 'request_too_large', message: '重新定位请求不能超过 64 KiB' },
        { status: 413, headers: BATCH_NO_STORE_HEADERS },
      );
    }
    return batchRouteErrorResponse(error, 'desktop_relocate_linked_invalid', '原片重新定位请求格式不正确');
  }

  let db: Database.Database;
  try {
    await assertBatchApiReady();
    await assertFormulaApiReady();
    db = getDb();
    const project = db.prepare('SELECT id FROM live_mixcut_projects WHERE id = ? AND deletedAt IS NULL').get(input.projectId);
    if (!project) throw new BatchDomainError('not_found', '任务不存在');
  } catch (error) {
    return batchRouteErrorResponse(error, 'desktop_relocate_linked_unavailable', '当前无法重新定位本机原片');
  }

  try {
    await relocateLinkedSource(db, input.projectId, input.assetId, {
      sourceId: input.sourceId,
      newFilePath: input.filePath,
    });
    return NextResponse.json({ relocated: true }, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(
      normalizeRelocateError(error),
      'desktop_relocate_linked_failed',
      '原片重新定位失败；同一内容才会被接受',
    );
  }
}
