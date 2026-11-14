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
  const unknownKeys = Object.keys(input).filter(key => key !== 'batchId');
  if (unknownKeys.length > 0) throw new Error('导入上下文只接受 batchId');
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
