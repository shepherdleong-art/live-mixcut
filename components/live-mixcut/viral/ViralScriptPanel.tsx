'use client';

import type { ReactNode } from 'react';
import SellingPointPanel from './SellingPointPanel';
import type { ScriptWriteNavigation } from './WriteScriptPanel';
import type { SellingPointLibraryLocateTarget } from './use-selling-point-library';
import type { TopicWriteHandler } from './topic-write-bridge';

/** 第一步脚本区的两种来源：导入脚本表（现有流程） / AI 写脚本（本功能）。 */
export type ViralScriptSource = 'import' | 'viral';

export default function ViralScriptPanel({ projectId, batchId, source, onSourceChange, readOnly, importView, navigation, onInputChanged,
  materialRevision, aiModelId, onModelLock, onOpenMaterials, onManualAdd, manualAddBusy, active = true,
  onLocateMaterial, returnNonce, onWriteScripts }: {
  projectId: string;
  batchId: string;
  source: ViralScriptSource;
  onSourceChange: (source: ViralScriptSource) => void;
  readOnly: boolean;
  importView: ReactNode;
  navigation: ScriptWriteNavigation;
  materialRevision: number;
  onOpenMaterials: () => void;
  /** 确认脚本或修改素材使用状态后通知外层刷新输入。 */
  onInputChanged?: () => void | Promise<void>;
  /** 页面最上面选的「AI 模型」（工单 13）；提卖点、对照、写文案、配镜、改文案都用它。空字符串表示还没选。 */
  aiModelId: string;
  /** 某一步开始或停止运行时通知外层，运行中不能换模型。 */
  onModelLock?: (source: string, locked: boolean) => void;
  /** 打开「手动添加脚本」窗口；空批次和已有脚本批次共用。 */
  onManualAdd: () => void;
  manualAddBusy?: boolean;
  /** 当前「准备脚本」页签是否可见；不可见时不输出卖点库 DOM（组件仍挂载保留状态）。 */
  active?: boolean;
  /** 卖点库定位到原素材库（第二步/受控面板），由外层任务页切到第一步并选中素材。 */
  onLocateMaterial?: (target: SellingPointLibraryLocateTarget, source: 'preparation' | 'scripts' | 'control') => void;
  /** 从素材库返回时递增：恢复卖点库原展开/筛选/滚动/平台/焦点，受控面板按需重开。 */
  returnNonce?: number;
  /** 工单 10 写稿交接回调（未绑定时策划页明确禁用「AI 写脚本」）。 */
  onWriteScripts?: TopicWriteHandler;
}) {
  const choice = (value: ViralScriptSource, title: string) => {
    const selected = source === value;
    return <label className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm ${selected ? 'border-accent bg-accent/5' : 'border-hairline bg-surface hover:bg-surface-subtle'} ${readOnly ? 'cursor-not-allowed opacity-60' : ''}`}>
      <input type="radio" name="viral-script-source" value={value} checked={selected} disabled={readOnly}
        aria-label={title} onChange={() => onSourceChange(value)} />
      <span className="font-medium text-ink">{title}</span>
    </label>;
  };
  return <div className="space-y-4" data-batch-id={batchId}>
    <div className="flex flex-wrap items-center gap-2">
      <span className="mr-1 text-sm text-ink-secondary">脚本来源</span>
      {choice('viral', 'AI 写脚本')}
      {choice('import', '导入脚本表')}
      <button type="button" className="btn-secondary" disabled={readOnly || manualAddBusy}
        data-testid="manual-script-open" onClick={onManualAdd}>
        ＋ 手动添加脚本
      </button>
    </div>
    {source === 'import' ? importView : <>
      <SellingPointPanel active={active} variant="scripts" navigation={navigation} projectId={projectId} batchId={batchId} readOnly={readOnly}
        onOpenMaterials={onOpenMaterials}
        materialRevision={materialRevision} aiModelId={aiModelId} onModelLock={onModelLock} onMaterialChanged={onInputChanged}
        onLocateMaterial={onLocateMaterial} returnNonce={returnNonce} onWriteScripts={onWriteScripts} />
    </>}
  </div>;
}
