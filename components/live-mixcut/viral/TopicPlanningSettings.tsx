'use client';

import { VIRAL_PLATFORMS, type ViralPlatform } from '@/lib/live-mixcut/viral/platforms';
import type {
  ViralTopicPlanAudienceView, ViralTopicPlanGap, ViralTopicPlanView,
} from '@/lib/live-mixcut/viral/topic-plan-store';
import type { CustomAudienceDraft, PlanningUIState, TopicSettingsDraft } from './topic-planning-state';

export interface PlanningPointOption { id: string; title: string; checked: boolean }

const GAP_SEVERITY_LABELS: Record<ViralTopicPlanGap['severity'], string> = {
  blocking: '阻塞', warning: '警告', info: '提示',
};

function audienceKindLabel(audience: ViralTopicPlanAudienceView): string {
  return audience.source === 'ai' ? 'AI 建议（创作假设）' : '自定义人群（运营输入）';
}

/** 左栏：平台/计划条数、目标时长、每稿份数、爆文模板、声音方式、已选卖点摘要与调整卖点、人群与自定义人群。 */
export default function TopicPlanningSettings({
  view, editable, busy, settingsDraft, settingsDirty, points, ui, updateUI, audienceError, audienceNotice,
  onChangeCount, onChangeDuration, onChangeCopies, onChangeTemplate, onChangeVoiceMode, onSaveSettings,
  onOpenAdjust, onOpenMaterials, onSetAudienceMode, onToggleAssignedAudience, onCreateAudience,
  onStartEditAudience, onUpdateAudience, onDeleteAudience, onDraftChange, onEditDraftChange,
}: {
  view: ViralTopicPlanView;
  editable: boolean;
  busy: string | null;
  settingsDraft: TopicSettingsDraft;
  settingsDirty: boolean;
  points: readonly PlanningPointOption[];
  ui: PlanningUIState;
  updateUI: (patch: Partial<PlanningUIState>) => void;
  audienceError: string;
  audienceNotice: string;
  onChangeCount: (platform: ViralPlatform, value: number) => void;
  onChangeDuration: (platform: ViralPlatform, value: number) => void;
  onChangeCopies: (value: number) => void;
  onChangeTemplate: (platform: ViralPlatform, entryId: string) => void;
  onChangeVoiceMode: (mode: 'mixed' | 'narration') => void;
  onSaveSettings: () => void;
  onOpenAdjust: () => void;
  onOpenMaterials?: () => void;
  onSetAudienceMode: (mode: 'auto' | 'assigned') => void;
  onToggleAssignedAudience: (audienceId: string) => void;
  onCreateAudience: () => void;
  onStartEditAudience: (audience: ViralTopicPlanAudienceView) => void;
  onUpdateAudience: () => void;
  onDeleteAudience: (audienceId: string) => void;
  onDraftChange: (patch: Partial<CustomAudienceDraft>) => void;
  onEditDraftChange: (patch: Partial<CustomAudienceDraft>) => void;
}) {
  const titleOf = (id: string): string => points.find(point => point.id === id)?.title ?? id;
  const applicableIds = view.inputs.checkedFactIds;
  const applicableTitles = applicableIds.map(titleOf);
  const uncheckedPoints = points.filter(point => !point.checked && !applicableIds.includes(point.id));
  const blocked = !editable || busy !== null;
  const assigned = view.settings.assignedAudienceIds;
  const gapSeverity = (gap: ViralTopicPlanGap): string => GAP_SEVERITY_LABELS[gap.severity] ?? gap.severity;

  function focusTestId(testId: string): void {
    const element = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
    element?.focus();
  }

  return <div data-testid="planning-column-settings" aria-label="选题设置" className="min-w-0 space-y-3">
    <section className="card min-w-0 space-y-2.5 p-3" aria-label="策划设置">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink">选题设置</h3>
        <span className="text-[11px] text-ink-secondary">计划条数 ≠ 每稿份数</span>
      </div>
      <p className="text-[11px] leading-4 text-ink-tertiary">
        以下为已保存的批次当前值；修改后点「保存设置」才会生效。生成建议和后续生成设置共用这里的平台、模板与声音方式。
      </p>
      <div className="space-y-2">
        {VIRAL_PLATFORMS.map(platform => {
          const count = settingsDraft.platformCounts[platform] ?? 0;
          const templates = view.templatesByPlatform[platform] ?? [];
          const selectedTemplate = settingsDraft.templateEntryIdsByPlatform[platform]?.[0] ?? '';
          return <div key={platform} className="rounded-lg border border-hairline bg-surface-subtle p-2">
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-ink">
                <span className="min-w-[5.5em] font-medium">{platform}</span>
                <span className="text-ink-secondary">计划</span>
                <input type="number" min={0} max={50} step={1} inputMode="numeric"
                  aria-label={`${platform} 计划条数`} data-testid={`planning-count-${platform}`}
                  value={count} disabled={blocked}
                  className="w-16 rounded border border-hairline bg-surface px-2 py-1 text-sm text-ink"
                  onChange={event => onChangeCount(platform, Math.max(0, Math.min(50, Math.floor(Number(event.target.value) || 0))))} />
                <span className="text-ink-secondary">条</span>
              </label>
              <label className="flex items-center gap-1.5 text-xs text-ink-secondary">目标时长
                <input type="number" min={5} max={180} step={1} inputMode="numeric"
                  aria-label={`${platform} 目标时长（秒）`} data-testid={`planning-duration-${platform}`}
                  value={settingsDraft.durations[platform] ?? 30} disabled={blocked || count <= 0}
                  className="w-16 rounded border border-hairline bg-surface px-2 py-1 text-sm text-ink"
                  onChange={event => onChangeDuration(platform, Math.max(5, Math.min(180, Math.floor(Number(event.target.value) || 30))))} />
                秒
              </label>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <label className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-ink-secondary">爆文模板
                <select aria-label={`${platform} 爆文模板`} data-testid={`planning-template-${platform}`}
                  value={selectedTemplate} disabled={blocked || count <= 0}
                  className="min-w-0 flex-1 rounded border border-hairline bg-surface px-2 py-1 text-xs text-ink"
                  onChange={event => onChangeTemplate(platform, event.target.value)}>
                  <option value="">自动分配（按规则选可用模板）</option>
                  {templates.map(entry => <option key={entry.entryId} value={entry.entryId}>{entry.name || entry.scriptCode} · {entry.title}</option>)}
                </select>
              </label>
              {count > 0 && templates.length === 0 && <p className="basis-full text-[11px] break-words text-warn" data-testid={`planning-no-template-${platform}`}>
                「{platform}」没有可用且未停用的模板：请先导入/启用模板，或把计划条数改为 0。
              </p>}
            </div>
          </div>;
        })}
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block text-xs text-ink-secondary">每条出几份
          <select aria-label="每条出几份" data-testid="planning-copies" value={settingsDraft.copies} disabled={blocked}
            className="mt-1 w-full rounded-lg border border-hairline bg-surface px-2 py-1.5 text-sm text-ink"
            onChange={event => onChangeCopies(Number(event.target.value))}>
            {[1, 2, 3].map(value => <option key={value} value={value}>{value} 份</option>)}
          </select>
          <span className="mt-1 block text-[11px] text-ink-tertiary">多出的份数只换镜，不重复写相同文案。</span>
        </label>
        <label className="block text-xs text-ink-secondary">声音方式（与生成设置共用当前值）
          <select aria-label="声音方式" data-testid="planning-voice-mode" value={settingsDraft.voiceMode} disabled={blocked}
            className="mt-1 w-full rounded-lg border border-hairline bg-surface px-2 py-1.5 text-sm text-ink"
            onChange={event => onChangeVoiceMode(event.target.value === 'narration' ? 'narration' : 'mixed')}>
            <option value="mixed">{view.labels.voiceMode.mixed}</option>
            <option value="narration">{view.labels.voiceMode.narration}</option>
          </select>
          <span className="mt-1 block text-[11px] text-ink-tertiary">
            {settingsDraft.voiceMode === 'mixed' ? '口播镜头保留原声，其余文案由配音读。' : '全部文案由配音读，口播镜头只作画面、静音使用。'}
            改声音方式后只复核受影响口播，不会静默改写已审正文。
          </span>
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-primary text-xs" data-testid="planning-save-settings"
          disabled={blocked || !settingsDirty} onClick={onSaveSettings}>
          {busy === 'settings' ? '正在保存设置…' : settingsDirty ? '保存设置' : '设置已保存'}
        </button>
        <span className="text-[11px] text-ink-secondary" data-testid="planning-settings-state">
          {settingsDirty ? '有未保存的设置改动（生成建议前请先保存）' : '已与服务器同步'}
        </span>
      </div>
      {!view.editable && <p className="text-[11px] text-ink-secondary">{view.readOnlyReason || '当前批次只读或输入已锁定，设置不可修改。'}</p>}
    </section>

    <section className="card min-w-0 space-y-2 p-3" aria-label="已选卖点摘要">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink">已选卖点</h3>
        <div className="flex flex-wrap gap-1">
          <button type="button" className="btn-secondary text-xs" data-testid="planning-adjust-sell-points"
            onClick={onOpenAdjust}>调整卖点</button>
          {onOpenMaterials && <button type="button" className="btn-secondary text-xs" data-testid="planning-open-materials" onClick={onOpenMaterials}>回准备素材</button>}
        </div>
      </div>
      <p className="text-xs text-ink-secondary" data-testid="planning-selected-points-meta">
        卖点库{view.inputs.libraryRevision > 0 ? `第 ${view.inputs.libraryRevision} 版` : '暂无可用版本'} · 已勾选适用事实 {applicableIds.length} 项{uncheckedPoints.length ? ` · 未勾选 ${uncheckedPoints.length} 项` : ''}{view.inputs.excludedFacts.length ? ` · 不适用当前型号 ${view.inputs.excludedFacts.length} 项` : ''}
      </p>
      <p className="text-[11px] text-ink-tertiary">已选决定本次策划的事实范围；未勾选参数不会由标题或组摘要带回。</p>
      {applicableTitles.length > 0
        ? <ul className="max-h-28 space-y-0.5 overflow-y-auto text-xs text-ink" data-testid="planning-selected-points">
          {applicableTitles.map((title, index) => <li key={`${title}:${index}`} className="break-words">· {title}</li>)}
        </ul>
        : <p className="text-xs text-warn" data-testid="planning-selected-points-empty">还没有已勾选且适用的卖点事实；可点「调整卖点」勾选，或走导入脚本表/手动脚本。</p>}
      {view.inputs.excludedFacts.length > 0 && <details className="text-xs text-ink-secondary" data-testid="planning-excluded-facts">
        <summary className="cursor-pointer">不适用当前款式/型号的事实（{view.inputs.excludedFacts.length} 项）</summary>
        <ul className="mt-1 space-y-0.5">
          {view.inputs.excludedFacts.map(fact => <li key={fact.factId} className="break-words">{fact.title}：{fact.reason}</li>)}
        </ul>
      </details>}
      <p className="text-[11px] text-ink-tertiary">「调整卖点」复用第一步的同一版本卖点库；保存后只复核受影响的策划/缺口，不重抽帧、不重提卖点、不改人工稿。</p>
    </section>

    <section className="card min-w-0 space-y-2 p-3" aria-label="目标消费人群">
      <h3 className="text-sm font-semibold text-ink">目标消费人群</h3>
      <div role="radiogroup" aria-label="人群模式" className="flex flex-wrap gap-2 text-xs">
        <label className={`flex items-center gap-1.5 rounded-lg border px-2 py-1.5 ${view.settings.audienceMode === 'auto' ? 'border-accent bg-accent/5 text-ink' : 'border-hairline text-ink-secondary'}`}>
          <input type="radio" name="planning-audience-mode" value="auto" data-testid="planning-audience-auto"
            checked={view.settings.audienceMode === 'auto'} disabled={blocked}
            onChange={() => onSetAudienceMode('auto')} />
          自动分配
        </label>
        <label className={`flex items-center gap-1.5 rounded-lg border px-2 py-1.5 ${view.settings.audienceMode === 'assigned' ? 'border-accent bg-accent/5 text-ink' : 'border-hairline text-ink-secondary'}`}>
          <input type="radio" name="planning-audience-mode" value="assigned" data-testid="planning-audience-assigned-radio"
            checked={view.settings.audienceMode === 'assigned'} disabled={blocked}
            onChange={() => onSetAudienceMode('assigned')} />
          指定人群
        </label>
      </div>
      <p className="text-[11px] leading-4 text-ink-tertiary">
        {view.settings.audienceMode === 'auto'
          ? '自动分配：无需预填，AI 按已勾选事实与可用实拍推测不同人群；来源标为创作假设，不是调研数据。'
          : '指定人群：只用下面勾选的既有人群/自定义人群；可多选。空集合会保留并提示，不会偷偷改回自动。'}
      </p>
      {view.settings.audienceMode === 'assigned' && assigned.length === 0 && <p role="alert" data-testid="planning-empty-assigned" className="rounded-lg border border-warn/40 bg-warn/5 p-2 text-xs text-warn">
        指定人群集合为空：请至少勾选一个人群，或切回「自动分配」。当前仍是「指定人群」，生成建议会被阻塞，不会偷偷改回自动。
      </p>}
      <ul className="space-y-1.5" aria-label="可用人群列表" data-testid="planning-audiences">
        {view.audiences.all.length === 0 && <li className="text-xs text-ink-secondary" data-testid="planning-audiences-empty">还没有人群：点「生成选题建议」让 AI 提出不同人群，或在下面新增自定义人群（纯文本）。</li>}
        {view.audiences.all.map(audience => {
          const isCustom = audience.source === 'custom';
          const editing = ui.editingAudienceId === audience.id;
          return <li key={audience.id} className="rounded-lg border border-hairline bg-surface-subtle p-2 text-xs" data-testid={`planning-audience-row-${audience.id}`}>
            <div className="flex flex-wrap items-start gap-2">
              {view.settings.audienceMode === 'assigned' && <input type="checkbox" className="mt-1" aria-label={`选择人群 ${audience.name}`}
                data-testid={`audience-select-${audience.id}`} checked={assigned.includes(audience.id)} disabled={blocked}
                onChange={() => onToggleAssignedAudience(audience.id)} />}
              <div className="min-w-0 flex-1">
                <p className="break-words font-medium text-ink">{audience.name}
                  <span className="ml-1 rounded-full border border-hairline bg-surface px-1.5 py-0.5 text-[10px] font-normal text-ink-secondary">{audienceKindLabel(audience)}</span>
                  {assigned.includes(audience.id) && <span className="ml-1 text-[10px] text-accent">已指定</span>}
                </p>
                {audience.scene && <p className="mt-0.5 break-words text-ink-secondary">场景：{audience.scene}</p>}
                {audience.painPoint && <p className="mt-0.5 break-words text-ink-secondary">痛点：{audience.painPoint}</p>}
                {audience.buyerQuestion && <p className="mt-0.5 break-words text-ink-secondary">买家问题：{audience.buyerQuestion}</p>}
                {audience.reasoning && <p className="mt-0.5 break-words text-ink-tertiary">推理：{audience.reasoning}</p>}
                <p className="mt-0.5 break-words text-[10px] text-ink-tertiary">{audience.hypothesisLabel}</p>
                {audience.uncertainties.length > 0 && <p className="mt-0.5 break-words text-[11px] text-warn">不确定：{audience.uncertainties.join('；')}</p>}
              </div>
              {isCustom && <div className="flex flex-wrap gap-1">
                <button type="button" className="btn-secondary px-2 py-0.5 text-[11px]" data-testid={`audience-edit-${audience.id}`}
                  disabled={blocked} onClick={() => onStartEditAudience(audience)}>编辑</button>
                <button type="button" className="btn-secondary px-2 py-0.5 text-[11px]" data-testid={`audience-delete-${audience.id}`}
                  disabled={blocked} onClick={() => updateUI({ deleteConfirmAudienceId: audience.id })}>删除</button>
              </div>}
            </div>
            {isCustom && ui.deleteConfirmAudienceId === audience.id && <div className="mt-1.5 flex flex-wrap items-center gap-1.5 rounded border border-warn/30 bg-warn/5 p-1.5" role="group" aria-label={`确认删除人群 ${audience.name}`}>
              <span className="text-[11px] text-warn">删除后引用它的选题保留快照并标待核对；不会改其他选题。</span>
              <button type="button" className="btn-secondary px-2 py-0.5 text-[11px]" data-testid={`audience-delete-confirm-${audience.id}`}
                disabled={blocked} onClick={() => onDeleteAudience(audience.id)}>确认删除</button>
              <button type="button" className="btn-secondary px-2 py-0.5 text-[11px]" data-testid={`audience-delete-cancel-${audience.id}`}
                onClick={() => updateUI({ deleteConfirmAudienceId: null })}>取消</button>
            </div>}
            {isCustom && editing && <div className="mt-2 space-y-1.5 border-t border-hairline pt-2" data-testid={`audience-edit-form-${audience.id}`}>
              <label className="block text-[11px] text-ink-secondary">人群名称<input type="text" aria-label="编辑人群名称" data-testid="audience-edit-name" value={ui.audienceEditDraft.name} disabled={blocked}
                className="mt-0.5 w-full rounded border border-hairline bg-surface px-2 py-1 text-xs text-ink" onChange={event => onEditDraftChange({ name: event.target.value })} /></label>
              <label className="block text-[11px] text-ink-secondary">场景（纯文本）<textarea rows={2} aria-label="编辑人群场景" data-testid="audience-edit-scene" value={ui.audienceEditDraft.scene} disabled={blocked}
                className="mt-0.5 w-full rounded border border-hairline bg-surface px-2 py-1 text-xs text-ink" onChange={event => onEditDraftChange({ scene: event.target.value })} /></label>
              <label className="block text-[11px] text-ink-secondary">痛点（纯文本）<textarea rows={2} aria-label="编辑人群痛点" data-testid="audience-edit-pain" value={ui.audienceEditDraft.painPoint} disabled={blocked}
                className="mt-0.5 w-full rounded border border-hairline bg-surface px-2 py-1 text-xs text-ink" onChange={event => onEditDraftChange({ painPoint: event.target.value })} /></label>
              <label className="block text-[11px] text-ink-secondary">买家问题（具体生活决策）<input type="text" aria-label="编辑人群买家问题" data-testid="audience-edit-question" value={ui.audienceEditDraft.buyerQuestion} disabled={blocked}
                className="mt-0.5 w-full rounded border border-hairline bg-surface px-2 py-1 text-xs text-ink" onChange={event => onEditDraftChange({ buyerQuestion: event.target.value })} /></label>
              <label className="block text-[11px] text-ink-secondary">切入角度<input type="text" aria-label="编辑人群切入角度" data-testid="audience-edit-angle" value={ui.audienceEditDraft.angle} disabled={blocked}
                className="mt-0.5 w-full rounded border border-hairline bg-surface px-2 py-1 text-xs text-ink" onChange={event => onEditDraftChange({ angle: event.target.value })} /></label>
              <label className="block text-[11px] text-ink-secondary">主卖点（可选，只能选当前已勾选且适用）
                <select aria-label="编辑人群主卖点" data-testid="audience-edit-primary" value={ui.audienceEditDraft.primaryPointId} disabled={blocked}
                  className="mt-0.5 w-full rounded border border-hairline bg-surface px-2 py-1 text-xs text-ink" onChange={event => onEditDraftChange({ primaryPointId: event.target.value })}>
                  <option value="">不指定（只用场景与痛点）</option>
                  {(view.inputs.primaryFactIds ?? applicableIds).map(id => <option key={id} value={id}>{titleOf(id)}</option>)}
                  {ui.audienceEditDraft.primaryPointId && !applicableIds.includes(ui.audienceEditDraft.primaryPointId) && <option value={ui.audienceEditDraft.primaryPointId}>（已失效）{titleOf(ui.audienceEditDraft.primaryPointId)}</option>}
                </select>
              </label>
              <div className="flex flex-wrap gap-1.5">
                <button type="button" className="btn-primary px-2 py-1 text-[11px]" data-testid="audience-edit-save" disabled={blocked} onClick={onUpdateAudience}>{busy === 'audience-update' ? '正在保存…' : '保存修改'}</button>
                <button type="button" className="btn-secondary px-2 py-1 text-[11px]" data-testid="audience-edit-cancel" disabled={blocked || busy === 'audience-update'}
                  onClick={() => updateUI({ editingAudienceId: null })}>取消编辑</button>
              </div>
            </div>}
          </li>;
        })}
      </ul>
      <div className="rounded-lg border border-hairline bg-surface-subtle p-2 text-xs" data-testid="planning-custom-audience">
        <p className="font-medium text-ink">新增自定义人群（纯文本，增改删）</p>
        <div className="mt-2 space-y-1.5">
          <label className="block text-[11px] text-ink-secondary">人群名称（必填，不能与既有人群重名）
            <input type="text" aria-label="新自定义人群名称" data-testid="audience-new-name" value={ui.customDraft.name} disabled={blocked}
              className="mt-0.5 w-full rounded border border-hairline bg-surface px-2 py-1 text-xs text-ink" onChange={event => onDraftChange({ name: event.target.value })} />
          </label>
          <label className="block text-[11px] text-ink-secondary">生活场景（纯文本）
            <textarea rows={2} aria-label="新自定义人群场景" data-testid="audience-new-scene" value={ui.customDraft.scene} disabled={blocked}
              className="mt-0.5 w-full rounded border border-hairline bg-surface px-2 py-1 text-xs text-ink" onChange={event => onDraftChange({ scene: event.target.value })} />
          </label>
          <label className="block text-[11px] text-ink-secondary">具体痛点
            <textarea rows={2} aria-label="新自定义人群痛点" data-testid="audience-new-pain" value={ui.customDraft.painPoint} disabled={blocked}
              className="mt-0.5 w-full rounded border border-hairline bg-surface px-2 py-1 text-xs text-ink" onChange={event => onDraftChange({ painPoint: event.target.value })} />
          </label>
          <label className="block text-[11px] text-ink-secondary">买家问题（具体生活决策）
            <input type="text" aria-label="新自定义人群买家问题" data-testid="audience-new-question" value={ui.customDraft.buyerQuestion} disabled={blocked}
              className="mt-0.5 w-full rounded border border-hairline bg-surface px-2 py-1 text-xs text-ink" onChange={event => onDraftChange({ buyerQuestion: event.target.value })} />
          </label>
          <label className="block text-[11px] text-ink-secondary">切入角度
            <input type="text" aria-label="新自定义人群切入角度" data-testid="audience-new-angle" value={ui.customDraft.angle} disabled={blocked}
              className="mt-0.5 w-full rounded border border-hairline bg-surface px-2 py-1 text-xs text-ink" onChange={event => onDraftChange({ angle: event.target.value })} />
          </label>
          <label className="block text-[11px] text-ink-secondary">主卖点（可选）
            <select aria-label="新自定义人群主卖点" data-testid="audience-new-primary" value={ui.customDraft.primaryPointId} disabled={blocked}
              className="mt-0.5 w-full rounded border border-hairline bg-surface px-2 py-1 text-xs text-ink" onChange={event => onDraftChange({ primaryPointId: event.target.value })}>
              <option value="">不指定（只用场景与痛点）</option>
              {(view.inputs.primaryFactIds ?? applicableIds).map(id => <option key={id} value={id}>{titleOf(id)}</option>)}
            </select>
          </label>
          <button type="button" className="btn-primary px-2 py-1 text-[11px]" data-testid="audience-create-submit" disabled={blocked} onClick={onCreateAudience}>
            {busy === 'audience-create' ? '正在保存…' : '新增自定义人群'}
          </button>
          <p className="text-[11px] leading-4 text-ink-tertiary">纯文本保存为运营设定，不是真实调研/订单/使用数据；空白、重名、不适用的主卖点会报错且不新增。</p>
        </div>
      </div>
      {audienceError && <p role="alert" data-testid="audience-form-error" className="break-words rounded-lg border border-fail/40 bg-fail/5 p-2 text-xs text-fail">{audienceError}</p>}
      {audienceNotice && <p role="status" data-testid="audience-notice" className="break-words rounded-lg border border-ok/30 bg-ok/5 p-2 text-xs text-ink">{audienceNotice}</p>}
    </section>

    {view.gaps.length > 0 && <section className="card min-w-0 space-y-1.5 p-3" aria-label="选题缺口与提示">
      <h3 className="text-sm font-semibold text-ink">缺口与提示</h3>
      <ul className="space-y-1" data-testid="planning-gaps-left">
        {view.gaps.map((gap, index) => <li key={`${gap.code}:${index}`} className="break-words text-[11px] text-ink-secondary">
          <span className="mr-1 rounded-full border border-hairline px-1.5 py-0.5 text-[10px] text-ink-secondary">{gapSeverity(gap)}</span>
          {gap.message}
          {gap.code === 'empty_assigned_audiences' && <button type="button" className="ml-1 text-accent hover:underline" onClick={() => focusTestId('audience-select-' + (view.audiences.all[0]?.id ?? ''))}>去选择人群</button>}
        </li>)}
      </ul>
    </section>}
  </div>;
}
