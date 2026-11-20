/** 浏览器与 API 共用限额；这里只计算批次，不接触文件内容或本地路径。 */
export const FORMULA_VIDEO_UPLOAD_LIMITS = { fileBytes: 256 * 1024 * 1024, requestBytes: 512 * 1024 * 1024, fileCount: 100 } as const;

/**
 * 工作台生成的预览代理与未完成文件：上传/扫描时跳过，避免代理被编号、
 * 分析或选作正式素材。目录名 `proxy` 同样跳过。
 */
export function isPreviewProxyUpload(file: { name: string; webkitRelativePath?: string }): boolean {
  const segments = (file.webkitRelativePath || file.name).replaceAll('\\', '/').split('/');
  if (segments.slice(0, -1).some(segment => segment.toLowerCase() === 'proxy')) return true;
  const name = (segments.at(-1) ?? '').toLowerCase();
  if (name.endsWith('.part.mp4')) return true;
  const match = /^(.*)_proxy(-[0-9a-f]{8})?\.mp4$/.exec(name);
  return Boolean(match);
}

export function groupFormulaVideoUploads<T extends { name: string; size: number; webkitRelativePath?: string }>(files: T[]): {
  batches: T[][]; rejected: Array<{ file: T; message: string }>;
} {
  const batches: T[][] = [];
  const rejected: Array<{ file: T; message: string }> = [];
  let batch: T[] = [];
  let bytes = 0;
  for (const file of files) {
    // 工作台产出的代理和未完成文件不是正式素材，静默跳过（不报错）。
    if (isPreviewProxyUpload(file)) continue;
    const message = !/\.(mp4|mov|avi|webm)$/i.test(file.name) ? '仅支持 MP4、MOV、AVI、WebM 视频文件'
      : !Number.isSafeInteger(file.size) || file.size <= 0 ? '文件为空或大小无效'
      : file.size > FORMULA_VIDEO_UPLOAD_LIMITS.fileBytes ? '单个视频不能超过 256 MiB' : '';
    if (message) { rejected.push({ file, message }); continue; }
    // 小批传输降低浏览器内存占用；单个大文件独立上传，仍受服务端硬上限约束。
    if (batch.length && (batch.length >= 20 || bytes + file.size > 64 * 1024 * 1024)) {
      batches.push(batch); batch = []; bytes = 0;
    }
    batch.push(file); bytes += file.size;
  }
  if (batch.length) batches.push(batch);
  return { batches, rejected };
}
