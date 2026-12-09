import type { LinkedImportContext, LinkedImportResult } from './import-contract';

export type ThemePreference = 'light' | 'dark' | 'system';

export type {
  LinkedImportContext,
  LinkedImportFailure,
  LinkedImportProgress,
  LinkedImportResult,
  LinkedImportStatus,
} from './import-contract';

export interface DesktopBridge {
  platform(): Promise<'macos' | 'windows'>;
  /**
   * 原生选择本机原片并逐条登记原路径。只接受批次上下文；渲染进程不能
   * 提交任意绝对路径，路径只能来自原生选择器。
   */
  chooseMediaFiles(context?: LinkedImportContext): Promise<LinkedImportResult>;
  chooseFolder(context?: LinkedImportContext): Promise<LinkedImportResult | null>;
  /** 原生选择配乐曲库文件夹，仅返回所选目录路径（不做文件上传）。 */
  chooseBgmFolder?: () => Promise<string | null>;
  /** 停止本次逐条登记；已成功的条目保留。requestId 来自进度事件。 */
  cancelLinkedImport(requestId: string): Promise<boolean>;
  getAppVersion(): Promise<string>;
  relocateLinkedSource(assetId: string, sourceId: string): Promise<{ relocated: boolean }>;
  openFolder(relativePath: string): Promise<{ opened: boolean; message?: string }>;
  revealItem(relativePath: string): Promise<{ revealed: boolean; message?: string }>;
  setThemePreference(preference: ThemePreference): Promise<void>;
  onQuitRequested(callback: () => void): () => void;
}

declare global {
  interface Window {
    desktopBridge?: DesktopBridge;
  }
}
