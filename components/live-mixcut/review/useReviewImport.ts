import { useState, useSyncExternalStore } from 'react';

const subscribe = () => () => {};
const hasPicker = () => typeof window.desktopBridge?.chooseMediaFiles === 'function';
const serverSnapshot = () => false;

export function useReviewImport(batchId: string, planId: string | null) {
  const desktop = useSyncExternalStore(subscribe, hasPicker, serverSnapshot);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState('');
  const [importNotice, setImportNotice] = useState('');

  async function choose(onImported: (ids: string[]) => Promise<void> | void) {
    const bridge = window.desktopBridge;
    if (importing || !bridge?.chooseMediaFiles || !batchId?.trim() || !planId?.trim()) return;
    setImporting(true);
    setImportError('');
    setImportNotice('');
    try {
      const result = await bridge.chooseMediaFiles({ batchId, planId });
      setImportError(result.failed.map(item => `${item.name}：${item.message}`).join('；'));
      if (result.assetIds?.length) await onImported(result.assetIds);
    } catch {
      setImportError('无法添加原片，请检查桌面端和原片后重试。');
    } finally {
      setImporting(false);
    }
  }

  return { desktop, importing, importError, setImportError, importNotice, setImportNotice, choose };
}
