import path from 'node:path';

/**
 * 桌面原路径登记的纯契约：请求体、导入上下文、回执解析和进度事件。
 *
 * 这一层只处理字符串和计数，不读文件、不碰 Electron，因此可以在 Node
 * 测试里直接验证。绝对路径只允许出现在「主进程 → 回环接口」的请求体中；
 * 回执与进度事件一律只保留 basename，避免把本机路径交给渲染进程。
 */

export type LinkedImportStatus = 'processing' | 'imported' | 'skipped' | 'failed';

export interface LinkedImportContext {
  /** 当前公式批次；只用于回环接口校验批次归属，不能带文件路径。 */
  batchId?: string;
  planId?: string;
}

export interface LinkedImportRequestBody {
  projectId: string;
  batchId?: string;
  /** 单条原生选择路径；本票每次请求只发一条。 */
  filePaths: [string];
}

export interface LinkedImportFailure {
  index: number;
  name: string;
  message: string;
}

export interface LinkedImportResult {
  assetIds?: string[];
  requestId: string;
  total: number;
  imported: number;
  skipped: number;
  failed: LinkedImportFailure[];
}

export interface LinkedImportProgress {
  requestId: string;
  completed: number;
  total: number;
  /** 当前文件的 basename，绝不能是绝对路径。 */
  name: string;
  status: LinkedImportStatus;
}

/** 只保留安全的文件名；盘符、目录和越级片段都在这里被剥掉。 */
export function safeLinkedDisplayName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.replaceAll('\\', '/');
  const base = path.posix.basename(normalized);
  if (!base || base === '.' || base === '..' || base.length > 255) return null;
  if (base.includes('/') || base.includes('\0')) return null;
  return base;
}

/**
 * 渲染进程只能传批次上下文，不能传 filePath。
 * 未知字段直接拒绝，避免以后误把渲染进程路径塞进原生选择流程。
 */
export function normalizeLinkedImportContext(value: unknown): LinkedImportContext | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('导入上下文格式不正确');
  const input = value as Record<string, unknown>;
  if ('filePath' in input) throw new Error('导入上下文不能接受 filePath，原片路径只能来自原生选择');
  const unknownKeys = Object.keys(input).filter(key => key !== 'batchId' && key !== 'planId');
  if (unknownKeys.length > 0) throw new Error('导入上下文只接受 batchId 和 planId');
  if (input.planId !== undefined) {
    const validId = (id: unknown): id is string => typeof id === 'string' && /^[\w-]{1,200}$/.test(id);
    if (!validId(input.planId) || !validId(input.batchId)) throw new Error('成片导入需要有效的 batchId 和 planId');
    return { batchId: input.batchId, planId: input.planId };
  }
  if (input.batchId === undefined) return {};
  if (typeof input.batchId !== 'string' || !input.batchId || input.batchId.length > 200
    || /[\u0000-\u001f\u007f]/.test(input.batchId)) {
    throw new Error('导入上下文的 batchId 无效');
  }
  return { batchId: input.batchId };
}

/** 主进程逐条发送请求体；每次只带一条路径，失败互不影响。 */
export function buildLinkedImportRequestBody(input: {
  projectId: string;
  batchId?: string;
  filePath: string;
}): LinkedImportRequestBody {
  if (!input.projectId) throw new Error('缺少 projectId');
  if (typeof input.filePath !== 'string' || !input.filePath) throw new Error('缺少原片路径');
  return {
    projectId: input.projectId,
    ...(input.batchId ? { batchId: input.batchId } : {}),
    filePaths: [input.filePath],
  };
}

function integerIndex(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : fallback;
}

function safeMessage(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, 500);
}

/**
 * 解析回环接口回执。服务端返回逐条 receipts；旧主进程只认 assetIds/errors，
 * 这里仍然兼容两种形状。任何文件名都会被压成 basename。
 */
export function parseLinkedImportResponse(payload: unknown): {
  imported: number;
  skipped: number;
  failed: LinkedImportFailure[];
  assetIds: string[];
} {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('原片登记服务返回了无效结果');
  }
  const input = payload as Record<string, unknown>;
  const assetIds = Array.isArray(input.assetIds)
    ? input.assetIds.filter((value): value is string => typeof value === 'string')
    : [];
  const rawReceipts = Array.isArray(input.receipts) ? input.receipts : [];
  if (rawReceipts.length === 0 && !Array.isArray(input.assetIds) && !Array.isArray(input.errors)) {
    throw new Error('原片登记服务返回了无效结果');
  }

  let imported = 0;
  let skipped = 0;
  const failed: LinkedImportFailure[] = [];
  rawReceipts.forEach((raw, position) => {
    if (!raw || typeof raw !== 'object') return;
    const receipt = raw as Record<string, unknown>;
    const index = integerIndex(receipt.index, position);
    const name = safeLinkedDisplayName(receipt.name) ?? '原片';
    const status = receipt.status;
    if (status === 'imported') {
      imported += 1;
    } else if (status === 'skipped') {
      skipped += 1;
    } else {
      failed.push({ index, name, message: safeMessage(receipt.message) || '原片登记失败' });
    }
  });

  // 兼容只返回 assetIds/errors 的旧服务：没有 receipts 时按资产与错误计数。
  if (rawReceipts.length === 0) {
    imported = assetIds.length;
    const rawErrors = Array.isArray(input.errors) ? input.errors : [];
    rawErrors.forEach((raw, position) => {
      if (!raw || typeof raw !== 'object') return;
      const error = raw as Record<string, unknown>;
      failed.push({
        index: integerIndex(error.index, position),
        name: safeLinkedDisplayName(error.name) ?? '原片',
        message: safeMessage(error.message) || '原片登记失败',
      });
    });
  }

  return { imported, skipped, failed, assetIds };
}

/** 进度事件只携带 basename 和状态；绝不能让绝对路径穿过隔离边界。 */
export function linkedImportProgress(input: {
  requestId: string;
  completed: number;
  total: number;
  filePath: string;
  status: LinkedImportStatus;
}): LinkedImportProgress {
  const total = Math.max(0, Math.floor(input.total));
  const completed = Math.max(0, Math.min(Math.floor(input.completed), total));
  return {
    requestId: input.requestId,
    completed,
    total,
    name: safeLinkedDisplayName(input.filePath) ?? '原片',
    status: input.status,
  };
}

/** 单条原片登记的默认超时；桌面主进程可注入更短值用于测试。 */
export const LINKED_IMPORT_ITEM_TIMEOUT_MS = 10 * 60 * 1000;
export const LINKED_IMPORT_CANCELLED_MESSAGE = '已停止';

export interface LinkedImportPostResult {
  imported: number;
  skipped: number;
  failed: LinkedImportFailure[];
}

export interface RunLinkedImportBatchInput {
  requestId: string;
  filePaths: readonly string[];
  /** 单条登记超时；默认 10 分钟。 */
  timeoutMs?: number;
  /** 用户点击「停止本次导入」时中止；已成功的条目保留。 */
  signal?: AbortSignal;
  /**
   * 发送单条登记请求。必须把 signal 传给 fetch；超时或取消时它会被中止。
   * 返回值只包含计数和失败回执，绝不能包含绝对路径。
   */
  post: (filePath: string, index: number, signal: AbortSignal) => Promise<LinkedImportPostResult>;
  onProgress?: (progress: LinkedImportProgress) => void;
}

function timeoutLabel(timeoutMs: number): string {
  return timeoutMs >= 60_000
    ? `${Math.round(timeoutMs / 60_000)} 分钟`
    : `${Math.max(1, Math.round(timeoutMs / 1_000))} 秒`;
}

/** 超时回执使用可读中文原因，不暴露底层堆栈或路径。 */
export function linkedImportTimeoutMessage(timeoutMs: number): string {
  return `原片登记超过 ${timeoutLabel(timeoutMs)}，已跳过这一条`;
}

/** 失败原因不能夹带绝对路径；无法安全展示时用固定中文原因。 */
function safeLinkedImportFailureMessage(error: unknown, filePath: string): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const stripped = raw
    .replaceAll(filePath, '原片')
    .replace(/[A-Za-z]:[\\/][^\s"'<>]*/g, '原片')
    .trim();
  if (!stripped || /[\\/]/.test(stripped)) return '原片登记失败';
  return stripped.slice(0, 300);
}

/**
 * 逐条登记原片的可测试执行层：单条超时、用户取消、剩余条目不再发起、
 * 已成功条目保留，失败回执只含 basename 和安全中文原因。
 *
 * 主进程只负责原生选择和真实 fetch；这个纯函数负责顺序、超时、取消和回执口径。
 */
export async function runLinkedImportBatch(input: RunLinkedImportBatchInput): Promise<LinkedImportResult> {
  const total = input.filePaths.length;
  const timeoutMs = input.timeoutMs ?? LINKED_IMPORT_ITEM_TIMEOUT_MS;
  const cancelSignal = input.signal;
  const importedFailures: LinkedImportFailure[] = [];
  let imported = 0;
  let skipped = 0;

  const report = (completed: number, filePath: string, status: LinkedImportStatus): void => {
    input.onProgress?.(linkedImportProgress({
      requestId: input.requestId, completed, total, filePath, status,
    }));
  };
  const fail = (index: number, filePath: string, message: string): void => {
    importedFailures.push({ index, name: safeLinkedDisplayName(filePath) ?? '原片', message });
    report(index + 1, filePath, 'failed');
  };
  /** 取消后剩余条目直接标记失败，不再发起任何请求。 */
  const failRemaining = (from: number): void => {
    for (let index = from; index < total; index += 1) {
      fail(index, input.filePaths[index], LINKED_IMPORT_CANCELLED_MESSAGE);
    }
  };

  for (let index = 0; index < total; index += 1) {
    const filePath = input.filePaths[index];
    if (cancelSignal?.aborted) {
      failRemaining(index);
      break;
    }
    report(index, filePath, 'processing');
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const itemSignal = cancelSignal
      ? AbortSignal.any([cancelSignal, timeoutSignal])
      : timeoutSignal;
    try {
      const result = await input.post(filePath, index, itemSignal);
      if (cancelSignal?.aborted) {
        fail(index, filePath, LINKED_IMPORT_CANCELLED_MESSAGE);
        failRemaining(index + 1);
        break;
      }
      if (timeoutSignal.aborted) {
        fail(index, filePath, linkedImportTimeoutMessage(timeoutMs));
        continue;
      }
      imported += Math.max(0, Math.floor(result.imported));
      skipped += Math.max(0, Math.floor(result.skipped));
      if (result.failed.length > 0) {
        const message = result.failed[0]?.message || '原片登记失败';
        fail(index, filePath, safeLinkedImportFailureMessage(message, filePath));
      } else {
        report(index + 1, filePath, result.skipped > 0 ? 'skipped' : 'imported');
      }
    } catch (error) {
      if (cancelSignal?.aborted) {
        fail(index, filePath, LINKED_IMPORT_CANCELLED_MESSAGE);
        failRemaining(index + 1);
        break;
      }
      if (timeoutSignal.aborted) {
        fail(index, filePath, linkedImportTimeoutMessage(timeoutMs));
        continue;
      }
      fail(index, filePath, safeLinkedImportFailureMessage(error, filePath));
    }
  }

  return {
    requestId: input.requestId,
    total,
    imported,
    skipped,
    failed: importedFailures,
  };
}
