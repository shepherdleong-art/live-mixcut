import path from 'node:path';
import type Database from 'better-sqlite3';
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { DESKTOP_NO_STORE_HEADERS, isDesktopRequestAuthorized } from '@/lib/desktop-request-auth';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import { registerLinkedSource } from '@/lib/live-mixcut/media-catalog';
import { assertFormulaApiReady } from '@/lib/live-mixcut/formula/runtime-readiness';
import { assertFormulaBatch, getFormulaCollection } from '@/lib/live-mixcut/formula/collection-store';
import { readFormulaInputEditing } from '@/lib/live-mixcut/formula/input-editing';
import { normalizeFormulaSourcePath, registerFormulaAssetBinding } from '@/lib/live-mixcut/formula/material-bindings';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../live-mixcut/batches/response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 回环请求只含单条路径和少量 ID，64 KiB 足够且能挡住误放大的请求体。 */
const MAX_BODY_BYTES = 64 * 1024;
/** 本票按单条路径处理；批量循环留在桌面主进程逐条调用。 */
const MAX_PATHS_PER_REQUEST = 1;

interface LinkedImportRequest {
  projectId: string;
  batchId: string;
  filePaths: string[];
}

interface LinkedImportReceipt {
  index: number;
  name: string;
  status: 'imported' | 'skipped' | 'failed';
  message?: string;
  assetId?: string;
  bindingId?: string;
}

class BodyTooLargeError extends Error {}

async function readBoundedJson(request: NextRequest): Promise<unknown> {
  const declaredLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    throw new BodyTooLargeError('请求体过大');
  }
  if (!request.body) throw new BatchDomainError('invalid_input', '请求体格式不正确');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new BodyTooLargeError('请求体过大');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock?.();
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new BatchDomainError('invalid_input', '请求体必须是有效的 JSON');
  }
}

function parseImportRequest(value: unknown): LinkedImportRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BatchDomainError('invalid_input', '请求体格式不正确');
  }
  const input = value as Record<string, unknown>;
  const projectId = typeof input.projectId === 'string' ? input.projectId.trim() : '';
  const batchId = typeof input.batchId === 'string' ? input.batchId.trim() : '';
  if (!projectId) throw new BatchDomainError('invalid_input', '缺少 projectId');
  if (!batchId) throw new BatchDomainError('invalid_input', '缺少 batchId');
  if (!Array.isArray(input.filePaths)) throw new BatchDomainError('invalid_input', 'filePaths 必须是数组');
  if (input.filePaths.length < 1 || input.filePaths.length > MAX_PATHS_PER_REQUEST) {
    throw new BatchDomainError('invalid_input', `每次只能登记 ${MAX_PATHS_PER_REQUEST} 条原片路径`);
  }
  const filePaths: string[] = [];
  for (const raw of input.filePaths) {
    if (typeof raw !== 'string') throw new BatchDomainError('invalid_input', '原片路径必须是字符串');
    if (!raw.trim()) throw new BatchDomainError('invalid_input', '原片路径不能为空');
    if (raw.includes('\0')) throw new BatchDomainError('invalid_input', '原片路径不能包含 NUL 字符');
    filePaths.push(raw);
  }
  return { projectId, batchId, filePaths };
}

/** 回执只展示 basename；越级片段和空名字统一回退成「原片」。 */
function receiptDisplayName(filePath: string): string {
  const base = path.basename(filePath.replaceAll('\\', '/'));
  return !base || base === '.' || base === '..' ? '原片' : base;
}

/** 桌面主进程只能提交原生选择得到的绝对路径；相对路径/越级注入一律失败。 */
function resolveDesktopSelectedPath(filePath: string): string {
  if (!path.isAbsolute(filePath)) throw new Error('必须使用原生选择得到的绝对路径');
  const resolved = path.resolve(filePath);
  if (!path.basename(resolved)) throw new Error('必须使用原生选择得到的绝对路径');
  return resolved;
}

/** 失败回执只给可照做的中文原因，不回显绝对路径或底层堆栈。 */
function publicLinkedImportError(error: unknown): string {
  if (error instanceof BatchDomainError) return error.message;
  const message = error instanceof Error ? error.message : '';
  if (message.includes('仅支持')) return '仅支持 MP4、MOV、AVI、WebM 视频文件';
  if (message.includes('文件不存在')) return '文件不存在或已被移动';
  if (message.includes('普通文件')) return '只能登记本机普通文件，不能使用符号链接或文件夹';
  if (message.includes('文件为空')) return '文件为空，不能登记';
  if (message.includes('扩展名') || message.includes('容器')) return '视频内容与文件扩展名不一致';
  if (message.includes('媒体信息')) return '无法读取视频容器或媒体信息，请确认文件未损坏';
  if (message.includes('变化')) return '文件在登记过程中发生变化，请重试';
  if (message.includes('绝对路径')) return '必须使用原生选择得到的绝对路径';
  return '原片登记失败，请确认文件可正常读取';
}

/** 找到当前项目内指向同一绝对路径的健康 linked 来源（用于判断重试是否跳过）。 */
function findExistingLinkedAssetId(db: Database.Database, projectId: string, absolutePath: string): string | undefined {
  const rows = db.prepare(`
    SELECT s.assetId, s.locationJson
    FROM live_mixcut_asset_sources s
    JOIN live_mixcut_assets a ON a.id = s.assetId
    WHERE a.projectId = ? AND s.sourceKind = 'linked' AND s.health = 'healthy'
  `).all(projectId) as Array<{ assetId: string; locationJson: string }>;
  for (const row of rows) {
    try {
      const location = JSON.parse(row.locationJson) as { kind?: unknown; absolutePath?: unknown };
      if (location?.kind !== 'linked' || typeof location.absolutePath !== 'string') continue;
      if (path.resolve(location.absolutePath) === absolutePath) return row.assetId;
    } catch {
      // 损坏的来源位置不命中，交给完整登记修复。
    }
  }
  return undefined;
}

function existingBindingId(db: Database.Database, projectId: string, batchId: string, assetId: string, sourcePath: string): string | null {
  const collection = getFormulaCollection(db, projectId, batchId);
  if (!collection) return null;
  const row = db.prepare(`
    SELECT id FROM live_mixcut_formula_asset_bindings
    WHERE collectionId = ? AND assetId = ? AND sourcePath = ?
  `).get(collection.id, assetId, sourcePath) as { id: string } | undefined;
  return row?.id ?? null;
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isDesktopRequestAuthorized(request)) {
    return NextResponse.json(
      { error: 'desktop_import_linked_denied', message: '只有桌面主进程可以登记本机原片' },
      { status: 403, headers: DESKTOP_NO_STORE_HEADERS },
    );
  }

  let input: LinkedImportRequest;
  try {
    input = parseImportRequest(await readBoundedJson(request));
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      return NextResponse.json(
        { error: 'request_too_large', message: '登记请求不能超过 64 KiB' },
        { status: 413, headers: BATCH_NO_STORE_HEADERS },
      );
    }
    return batchRouteErrorResponse(error, 'desktop_import_linked_invalid', '原片登记请求格式不正确');
  }

  let db: Database.Database;
  try {
    await assertBatchApiReady();
    await assertFormulaApiReady();
    db = getDb();
    const project = db.prepare('SELECT id FROM live_mixcut_projects WHERE id = ? AND deletedAt IS NULL').get(input.projectId);
    if (!project) throw new BatchDomainError('not_found', '任务不存在');
    // 批次归属、公式批次、可写/未冻结都在写入前统一校验。
    assertFormulaBatch(db, input.projectId, input.batchId, true);
    if (!readFormulaInputEditing(db, input.projectId, input.batchId).editable) {
      throw new BatchDomainError('conflict', '当前批次输入已冻结，请先建立新的输入版本');
    }
  } catch (error) {
    return batchRouteErrorResponse(error, 'desktop_import_linked_unavailable', '当前无法登记本机原片');
  }

  const receipts: LinkedImportReceipt[] = [];
  const assetIds: string[] = [];
  const errors: Array<{ index: number; message: string }> = [];

  for (const [index, rawFilePath] of input.filePaths.entries()) {
    const provisionalName = receiptDisplayName(rawFilePath);
    try {
      const absolutePath = resolveDesktopSelectedPath(rawFilePath);
      const name = receiptDisplayName(absolutePath);
      const sourcePath = normalizeFormulaSourcePath(name);
      const existingAssetId = findExistingLinkedAssetId(db, input.projectId, absolutePath);
      const wasBound = existingAssetId
        ? existingBindingId(db, input.projectId, input.batchId, existingAssetId, sourcePath)
        : null;
      const assetId = await registerLinkedSource(db, input.projectId, { filePath: absolutePath, displayName: name });
      const binding = registerFormulaAssetBinding(db, input.projectId, input.batchId, {
        assetId,
        sourcePath,
        assignDefaultCode: true,
      });
      const status: LinkedImportReceipt['status'] = wasBound ? 'skipped' : 'imported';
      receipts.push({
        index,
        name,
        status,
        ...(status === 'skipped' ? { message: '已登记且绑定未变化' } : {}),
        assetId,
        bindingId: binding.id,
      });
      if (!assetIds.includes(assetId)) assetIds.push(assetId);
    } catch (error) {
      const message = publicLinkedImportError(error);
      receipts.push({ index, name: provisionalName, status: 'failed', message });
      errors.push({ index, message });
    }
  }

  // assetIds/errors 保持旧桌面主进程的读取形状；新主进程按 receipts 逐条显示。
  return NextResponse.json({ receipts, assetIds, errors }, { headers: BATCH_NO_STORE_HEADERS });
}
