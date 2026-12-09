import { useState } from 'react';

/** 批量保存的逐项结果：界面据此说明成功 N 条、其余为什么跳过。 */
export interface FormulaMaterialUsageBatchOutcome {
  disabled: boolean;
  changed: Array<{ assetId: string; changed: boolean }>;
  changedAssetIds: string[];
  unchangedAssetIds: string[];
  revision: number;
}

function usageUrl(projectId: string, batchId: string): string {
  return `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/materials?projectId=${encodeURIComponent(projectId)}`;
}

export function useFormulaMaterialUsage(projectId: string, batchId: string, reload: () => Promise<void>) {
  const [savingAssetId, setSavingAssetId] = useState<string | null>(null);
  const [batchSaving, setBatchSaving] = useState(false);
  const [error, setError] = useState<{ assetId: string; message: string } | null>(null);

  async function setDisabled(assetId: string, disabled: boolean): Promise<boolean> {
    if (savingAssetId) return false;
    setSavingAssetId(assetId);
    setError(null);
    try {
      const response = await fetch(usageUrl(projectId, batchId), {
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

  /**
   * 批量标为废片 / 恢复使用。
   *
   * 服务端一次事务全成或全败，所以这里只在成功时刷新一次；失败把服务端给出的
   * 原因往上抛，界面负责念给剪辑师听。expectedRevision 用调用时的资料版本。
   */
  async function setDisabledBatch(assetIds: string[], disabled: boolean,
    expectedRevision: number): Promise<FormulaMaterialUsageBatchOutcome> {
    if (batchSaving || savingAssetId) throw new Error('正在保存素材状态，请稍候');
    setBatchSaving(true);
    setError(null);
    try {
      const response = await fetch(usageUrl(projectId, batchId), {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'set-usage-batch', assetIds, disabled, expectedRevision }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.message || '批量保存失败，请重试');
      await reload();
      return body as FormulaMaterialUsageBatchOutcome;
    } finally {
      setBatchSaving(false);
    }
  }

  return { setDisabled, setDisabledBatch, savingAssetId, batchSaving, error };
}
