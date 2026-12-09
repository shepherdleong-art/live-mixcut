import type { BatchBgmTrackView } from './bgm';
import type { BgmSourceSyncStatus } from './bgm-source-sync';

export type { BgmSourceSyncStatus };

export const BGM_ACCEPT_EXTENSIONS = '.mp3,.wav,.m4a,.aac,.flac,.ogg';
export const BGM_MAX_FILES = 100;
export const BGM_MAX_FILE_BYTES = 256 * 1024 * 1024;
export const BGM_MAX_TOTAL_BYTES = 512 * 1024 * 1024;

export interface BgmLibrarySnapshot {
  tracks: BatchBgmTrackView[];
  sourceDir: string | null;
  sync: BgmSourceSyncStatus;
}

export interface BgmUploadResult {
  firstSuccessfulTrackId: string | null;
  imported: BatchBgmTrackView[];
  reused: BatchBgmTrackView[];
  errors: Array<{ filename: string; message: string }>;
  tracks: BatchBgmTrackView[];
}

const DEFAULT_SYNC_STATUS: BgmSourceSyncStatus = {
  state: 'idle',
  sourceDir: null,
  total: 0,
  processed: 0,
  imported: 0,
  reused: 0,
  skipped: 0,
  failed: 0,
  currentFile: '',
  startedAt: null,
  finishedAt: null,
  errorMessage: null,
  sampleErrors: [],
};

/** 从受管相对路径（如 bgm/史诗震撼/foo.mp3）提取顶层风格分类；根目录文件返回空字符串。 */
export function bgmTrackCategory(relativePath: string): string {
  const normalized = relativePath.replaceAll('\\', '/').replace(/^bgm\//, '');
  const parts = normalized.split('/').filter(Boolean);
  return parts.length >= 2 ? parts[0]! : '';
}

function parseSnapshot(body: unknown, fallbackError: string): BgmLibrarySnapshot {
  const record = (body && typeof body === 'object' ? body : {}) as {
    tracks?: BatchBgmTrackView[];
    sourceDir?: string | null;
    sync?: BgmSourceSyncStatus;
    message?: string;
  };
  if (!Array.isArray(record.tracks)) {
    throw new Error(record.message || fallbackError);
  }
  return {
    tracks: record.tracks,
    sourceDir: typeof record.sourceDir === 'string' ? record.sourceDir : null,
    sync: record.sync ?? { ...DEFAULT_SYNC_STATUS, sourceDir: typeof record.sourceDir === 'string' ? record.sourceDir : null },
  };
}

export async function fetchBgmLibrarySnapshot(signal?: AbortSignal): Promise<BgmLibrarySnapshot> {
  const response = await fetch('/api/live-mixcut/bgm', { cache: 'no-store', signal });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error((body as { message?: string }).message || '曲库读取失败，请重试。');
  }
  return parseSnapshot(body, '曲库读取失败，请重试。');
}

export async function listBgmLibraryTracks(signal?: AbortSignal): Promise<BatchBgmTrackView[]> {
  return (await fetchBgmLibrarySnapshot(signal)).tracks;
}

export async function saveBgmLibrarySourceDir(
  sourceDir: string | null,
  startSync = true,
): Promise<BgmLibrarySnapshot> {
  const response = await fetch('/api/live-mixcut/bgm', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sourceDir, startSync }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error((body as { message?: string }).message || '保存音乐库路径失败，请检查路径后重试。');
  }
  return parseSnapshot(body, '保存音乐库路径失败。');
}

export async function syncBgmLibrarySourceDir(): Promise<BgmLibrarySnapshot> {
  const response = await fetch('/api/live-mixcut/bgm', {
    method: 'POST',
    headers: { 'x-creative-studio-action': 'sync-source' },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error((body as { message?: string }).message || '启动音乐库抓取失败，请检查路径。');
  }
  return parseSnapshot(body, '启动音乐库抓取失败。');
}

export async function cancelBgmLibrarySync(): Promise<BgmLibrarySnapshot> {
  const response = await fetch('/api/live-mixcut/bgm', {
    method: 'POST',
    headers: { 'x-creative-studio-action': 'cancel-sync' },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error((body as { message?: string }).message || '停止同步失败。');
  }
  return parseSnapshot(body, '停止同步失败。');
}

export async function rescanBgmLibraryTracks(): Promise<BatchBgmTrackView[]> {
  const response = await fetch('/api/live-mixcut/bgm', {
    method: 'POST',
    headers: { 'x-creative-studio-action': 'rescan' },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error((body as { message?: string }).message || '曲库扫描失败，请重试。');
  }
  return parseSnapshot(body, '曲库扫描失败，请重试。').tracks;
}

export async function uploadBgmLibraryFiles(files: File[]): Promise<BgmUploadResult> {
  if (!files.length) throw new Error('请选择至少一个音乐文件。');
  if (files.length > BGM_MAX_FILES) {
    throw new Error(`单次最多导入 ${BGM_MAX_FILES} 个音乐文件，请分批导入。`);
  }
  const oversized = files.find((file) => file.size > BGM_MAX_FILE_BYTES);
  if (oversized) {
    throw new Error(`“${oversized.name}”超过单文件 256 MB 限制。`);
  }
  if (files.reduce((size, file) => size + file.size, 0) > BGM_MAX_TOTAL_BYTES) {
    throw new Error('单次上传总大小不能超过 512 MB，请分批导入。');
  }

  const form = new FormData();
  for (const file of files) form.append('files', file);

  // 沿用公共曲库上传接口（与单条/批量共享 storage/bgm 与 final_edit_bgm_tracks）。
  const response = await fetch('/api/final-edit-bgm', { method: 'POST', body: form });
  const result = await response.json().catch(() => ({})) as Partial<BgmUploadResult> & { message?: string };
  if (
    (!response.ok && response.status !== 422)
    || !Array.isArray(result.imported)
    || !Array.isArray(result.reused)
    || !Array.isArray(result.errors)
    || !Array.isArray(result.tracks)
  ) {
    throw new Error(result.message || '音乐导入未完成，请重试。');
  }
  return {
    firstSuccessfulTrackId: result.firstSuccessfulTrackId ?? null,
    imported: result.imported,
    reused: result.reused,
    errors: result.errors,
    tracks: result.tracks,
  };
}
