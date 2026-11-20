import { useState } from 'react';

export function useFormulaMaterialUsage(projectId: string, batchId: string, reload: () => Promise<void>) {
  const [savingAssetId, setSavingAssetId] = useState<string | null>(null);
  const [error, setError] = useState<{ assetId: string; message: string } | null>(null);

  async function setDisabled(assetId: string, disabled: boolean): Promise<boolean> {
    if (savingAssetId) return false;
    setSavingAssetId(assetId);
    setError(null);
    try {
      const url = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/materials?projectId=${encodeURIComponent(projectId)}`;
      const response = await fetch(url, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'set-usage', assetId, disabled }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.message || '素材保存失败，请重试');
      }
      await reload();
      return true;
    } catch (err) {
      setError({ assetId, message: err instanceof Error ? err.message : '素材保存失败，请重试' });
      return false;
    } finally {
      setSavingAssetId(null);
    }
  }

  return { setDisabled, savingAssetId, error };
}
