/**
 * 工单 09：三栏选题策划的界面状态记忆（按 projectId:batchId 存在模块内）。
 *
 * 目的：从「看镜头」跳回第一步素材库、或切到别的页签再回第二步时，组件会被卸载重挂；
 * 选中计划、各栏滚动位置、手工编辑草稿、新选题草稿、自定义人群草稿、焦点位置不应丢失。
 * 服务端保存的计划/设置刷新后仍可恢复；本文件只记不提交的界面态，不写库、不调用模型。
 */
export interface PlanFormDraft {
  platform: string;
  audienceId: string;
  audienceName: string;
  scene: string;
  painPoint: string;
  buyerQuestion: string;
  primaryPointId: string;
  auxiliaryPointIds: string[];
  howProductSolves: string;
  benefit: string;
  angle: string;
  templateEntryId: string;
  voiceMode: string;
  uncertaintiesText: string;
}

export interface CustomAudienceDraft {
  name: string;
  scene: string;
  painPoint: string;
  buyerQuestion: string;
  angle: string;
  primaryPointId: string;
}

export interface TopicSettingsDraft {
  platformCounts: Record<string, number>;
  durations: Record<string, number>;
  copies: number;
  templateEntryIdsByPlatform: Record<string, string[]>;
  voiceMode: 'mixed' | 'narration';
}

export interface PlanningUIState {
  selectedPlanId: string | null;
  writeScope: 'ready' | 'selected';
  replaceChecked: boolean;
  editingPlanId: string | null;
  editDrafts: Record<string, PlanFormDraft>;
  adding: boolean;
  newDraft: PlanFormDraft;
  customDraft: CustomAudienceDraft;
  editingAudienceId: string | null;
  audienceEditDraft: CustomAudienceDraft;
  deleteConfirmPlanId: string | null;
  deleteConfirmAudienceId: string | null;
  focusKey: string;
  returnFocusPending: boolean;
  scrolls: { left: number; middle: number; right: number };
  adjustOpen: boolean;
  reopenAdjustOnReturn: boolean;
}

export function emptyPlanFormDraft(): PlanFormDraft {
  return {
    platform: '', audienceId: '', audienceName: '', scene: '', painPoint: '', buyerQuestion: '',
    primaryPointId: '', auxiliaryPointIds: [], howProductSolves: '', benefit: '', angle: '',
    templateEntryId: '', voiceMode: 'mixed', uncertaintiesText: '',
  };
}

export function emptyCustomAudienceDraft(): CustomAudienceDraft {
  return { name: '', scene: '', painPoint: '', buyerQuestion: '', angle: '', primaryPointId: '' };
}

function defaultState(): PlanningUIState {
  return {
    selectedPlanId: null, writeScope: 'ready', replaceChecked: false,
    editingPlanId: null, editDrafts: {}, adding: false, newDraft: emptyPlanFormDraft(),
    customDraft: emptyCustomAudienceDraft(), editingAudienceId: null, audienceEditDraft: emptyCustomAudienceDraft(),
    deleteConfirmPlanId: null, deleteConfirmAudienceId: null,
    focusKey: '', returnFocusPending: false,
    scrolls: { left: 0, middle: 0, right: 0 },
    adjustOpen: false, reopenAdjustOnReturn: false,
  };
}

const states = new Map<string, PlanningUIState>();

export function planningUIKey(projectId: string, batchId: string): string {
  return `${projectId}:${batchId}`;
}

export function readPlanningUI(projectId: string, batchId: string): PlanningUIState {
  const key = planningUIKey(projectId, batchId);
  const existing = states.get(key);
  if (existing) return existing;
  const created = defaultState();
  states.set(key, created);
  return created;
}

/** 同步写模块 store（不触发 React 渲染）；用于滚动/焦点等高频变化。 */
export function persistPlanningUI(projectId: string, batchId: string, patch: Partial<PlanningUIState>): void {
  const key = planningUIKey(projectId, batchId);
  const current = states.get(key) ?? defaultState();
  states.set(key, { ...current, ...patch });
}
