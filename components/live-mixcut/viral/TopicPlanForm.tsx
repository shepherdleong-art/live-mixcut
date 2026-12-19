'use client';

import { VIRAL_PLATFORMS } from '@/lib/live-mixcut/viral/platforms';
import type { ViralTopicPlanView } from '@/lib/live-mixcut/viral/topic-plan-store';
import type { PlanFormDraft } from './topic-planning-state';

type TemplateOption = { entryId: string; scriptCode: string; name: string; title: string };
function templatesForPlatform(view: ViralTopicPlanView, platform: string): TemplateOption[] {
  return (view.templatesByPlatform as Record<string, TemplateOption[]>)[platform] ?? [];
}

export interface PlanningPointOption { id: string; title: string; checked: boolean }

/**
 * 新增 / 修改单条选题共用的受控表单。
 * 只做编辑与提交，所有校验（空白、重名、不适用事实/候选、泛问句、重复选题、文本证据）交由 t08 服务端，
 * 失败时保留输入并显示服务端返回的原因；不在前端自造假成功或放宽校验。
 */
export default function TopicPlanForm({
  idPrefix, draft, view, points, busy, disabled, submitLabel, error, onChange, onSubmit, onCancel,
}: {
  idPrefix: string;
  draft: PlanFormDraft;
  view: ViralTopicPlanView;
  points: readonly PlanningPointOption[];
  busy: boolean;
  disabled: boolean;
  submitLabel: string;
  error: string;
  onChange: (patch: Partial<PlanFormDraft>) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const titleOf = (id: string): string => points.find(point => point.id === id)?.title || id;
  const applicableIds = view.inputs.checkedFactIds;
  const applicable = applicableIds.map(id => ({ id, title: titleOf(id) }));
  const platforms = VIRAL_PLATFORMS.filter(platform => (view.settings.platformCounts[platform] ?? 0) > 0 || platform === draft.platform);
  const templates = templatesForPlatform(view, draft.platform);
  const audiences = view.audiences.all;
  const audienceKnown = audiences.some(audience => audience.id === draft.audienceId);
  const useInlineAudience = draft.audienceId === '__new__' || (!audienceKnown && !audiences.length);
  const blocked = disabled || busy;

  return <form className="space-y-3" data-testid={`${idPrefix}-form`} onSubmit={event => { event.preventDefault(); if (!blocked) onSubmit(); }}>
    {error && <p role="alert" data-testid="plan-form-error" className="rounded-lg border border-fail/40 bg-fail/5 p-2 text-xs text-fail">{error}</p>}
    <div className="grid gap-2 sm:grid-cols-2">
      <label className="block text-xs text-ink-secondary">平台
        <select aria-label="平台" data-testid="plan-form-platform" value={draft.platform} disabled={blocked}
          className="mt-1 w-full rounded-lg border border-hairline bg-surface px-2 py-1.5 text-sm text-ink"
          onChange={event => {
            const platform = event.target.value;
            const allowedNext = templatesForPlatform(view, platform);
            onChange({
              platform,
              templateEntryId: allowedNext.some(entry => entry.entryId === draft.templateEntryId) ? draft.templateEntryId : '',
            });
          }}>
          {!draft.platform && <option value="">请选择平台</option>}
          {platforms.map(platform => <option key={platform} value={platform}>
            {platform}{(view.settings.platformCounts[platform] ?? 0) <= 0 ? '（计划条数为 0）' : ''}
          </option>)}
        </select>
      </label>
      <label className="block text-xs text-ink-secondary">目标人群
        <select aria-label="目标人群" data-testid="plan-form-audience" value={useInlineAudience && draft.audienceId !== '__new__' ? '__new__' : draft.audienceId} disabled={blocked}
          className="mt-1 w-full rounded-lg border border-hairline bg-surface px-2 py-1.5 text-sm text-ink"
          onChange={event => onChange({ audienceId: event.target.value })}>
          {!draft.audienceId && <option value="">请选择人群</option>}
          {!useInlineAudience && !draft.audienceId && !audiences.length && <option value="">（还没有可选用人群）</option>}
          {audiences.map(audience => <option key={audience.id} value={audience.id}>
            {`${audience.name}（${audience.source === 'ai' ? 'AI 建议·创作假设' : '自定义·运营输入'}）`}
          </option>)}
          <option value="__new__">使用新人群名称（纯文本，不冒充调研数据）</option>
        </select>
      </label>
      {useInlineAudience && <label className="block text-xs text-ink-secondary sm:col-span-2">新人群名称（纯文本）
        <input type="text" aria-label="新人群名称（纯文本）" data-testid="plan-form-audience-name" value={draft.audienceName} disabled={blocked}
          className="mt-1 w-full rounded-lg border border-hairline bg-surface px-2 py-1.5 text-sm text-ink"
          onChange={event => onChange({ audienceName: event.target.value })} />
      </label>}
    </div>
    <label className="block text-xs text-ink-secondary">生活场景
      <textarea aria-label="生活场景" data-testid="plan-form-scene" rows={2} value={draft.scene} disabled={blocked}
        className="mt-1 w-full rounded-lg border border-hairline bg-surface px-2 py-1.5 text-sm text-ink"
        onChange={event => onChange({ scene: event.target.value })} />
    </label>
    <label className="block text-xs text-ink-secondary">具体痛点 / 购买顾虑
      <textarea aria-label="具体痛点/购买顾虑" data-testid="plan-form-pain" rows={2} value={draft.painPoint} disabled={blocked}
        className="mt-1 w-full rounded-lg border border-hairline bg-surface px-2 py-1.5 text-sm text-ink"
        onChange={event => onChange({ painPoint: event.target.value })} />
    </label>
    <label className="block text-xs text-ink-secondary">买家问题（具体生活决策）
      <input type="text" aria-label="买家问题" data-testid="plan-form-question" value={draft.buyerQuestion} disabled={blocked}
        className="mt-1 w-full rounded-lg border border-hairline bg-surface px-2 py-1.5 text-sm text-ink"
        onChange={event => onChange({ buyerQuestion: event.target.value })} />
    </label>
    <div className="grid gap-2 sm:grid-cols-2">
      <label className="block text-xs text-ink-secondary">主卖点（当前已勾选且适用）
        <select aria-label="主卖点" data-testid="plan-form-primary" value={draft.primaryPointId} disabled={blocked}
          className="mt-1 w-full rounded-lg border border-hairline bg-surface px-2 py-1.5 text-sm text-ink"
          onChange={event => {
            const primaryPointId = event.target.value;
            onChange({ primaryPointId, auxiliaryPointIds: draft.auxiliaryPointIds.filter(id => id !== primaryPointId) });
          }}>
          {!draft.primaryPointId && <option value="">请选择主卖点</option>}
          {applicable.filter(fact => (view.inputs.primaryFactIds ?? applicableIds).includes(fact.id)).map(fact => <option key={fact.id} value={fact.id}>{fact.title}</option>)}
        </select>
      </label>
      <label className="block text-xs text-ink-secondary">爆文模板
        <select aria-label="爆文模板" data-testid="plan-form-template" value={draft.templateEntryId} disabled={blocked}
          className="mt-1 w-full rounded-lg border border-hairline bg-surface px-2 py-1.5 text-sm text-ink"
          onChange={event => onChange({ templateEntryId: event.target.value })}>
          <option value="">按规则自动分配</option>
          {templates.map(entry => <option key={entry.entryId} value={entry.entryId}>{entry.name || entry.scriptCode} · {entry.title}</option>)}
        </select>
      </label>
    </div>
    <fieldset className="rounded-lg border border-hairline bg-surface-subtle p-2">
      <legend className="px-1 text-xs text-ink-secondary">辅助卖点（可多选，仅当前已勾选且适用的事实）</legend>
      {applicable.length === 0 && <p className="text-xs text-warn">没有已勾选且适用的事实：请先在「调整卖点」勾选。</p>}
      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
        {applicable.filter(fact => fact.id !== draft.primaryPointId).map(fact => <label key={fact.id} className="flex items-center gap-1 text-xs text-ink">
          <input type="checkbox" data-testid={`plan-form-aux-${fact.id}`} checked={draft.auxiliaryPointIds.includes(fact.id)} disabled={blocked}
            onChange={event => onChange({
              auxiliaryPointIds: event.target.checked
                ? [...draft.auxiliaryPointIds.filter(id => id !== fact.id), fact.id]
                : draft.auxiliaryPointIds.filter(id => id !== fact.id),
            })} />
          {fact.title}
        </label>)}
      </div>
    </fieldset>
    <label className="block text-xs text-ink-secondary">如何解决（只写事实能支持的）
      <textarea aria-label="如何解决" data-testid="plan-form-solves" rows={2} value={draft.howProductSolves} disabled={blocked}
        className="mt-1 w-full rounded-lg border border-hairline bg-surface px-2 py-1.5 text-sm text-ink"
        onChange={event => onChange({ howProductSolves: event.target.value })} />
    </label>
    <label className="block text-xs text-ink-secondary">消费者实际利益
      <input type="text" aria-label="消费者实际利益" data-testid="plan-form-benefit" value={draft.benefit} disabled={blocked}
        className="mt-1 w-full rounded-lg border border-hairline bg-surface px-2 py-1.5 text-sm text-ink"
        onChange={event => onChange({ benefit: event.target.value })} />
    </label>
    <div className="grid gap-2 sm:grid-cols-2">
      <label className="block text-xs text-ink-secondary">切入角度
        <input type="text" aria-label="切入角度" data-testid="plan-form-angle" value={draft.angle} disabled={blocked}
          className="mt-1 w-full rounded-lg border border-hairline bg-surface px-2 py-1.5 text-sm text-ink"
          onChange={event => onChange({ angle: event.target.value })} />
      </label>
      <label className="block text-xs text-ink-secondary">声音方式
        <select aria-label="计划声音方式" data-testid="plan-form-voice" value={draft.voiceMode} disabled={blocked}
          className="mt-1 w-full rounded-lg border border-hairline bg-surface px-2 py-1.5 text-sm text-ink"
          onChange={event => onChange({ voiceMode: event.target.value })}>
          <option value="mixed">{view.labels.voiceMode.mixed}</option>
          <option value="narration">{view.labels.voiceMode.narration}</option>
        </select>
      </label>
    </div>
    <label className="block text-xs text-ink-secondary">不确定项（每行一条，可留空）
      <textarea aria-label="不确定项" data-testid="plan-form-uncertainties" rows={2} value={draft.uncertaintiesText} disabled={blocked}
        className="mt-1 w-full rounded-lg border border-hairline bg-surface px-2 py-1.5 text-xs text-ink"
        onChange={event => onChange({ uncertaintiesText: event.target.value })} />
    </label>
    {applicable.length === 0 && <p className="text-xs text-warn" data-testid="plan-form-no-facts">当前没有已勾选且适用的事实；请先到「调整卖点」勾选，或切到导入脚本表 / 手动脚本。</p>}
    {useInlineAudience && !draft.audienceName.trim() && <p className="text-xs text-ink-tertiary">将创建纯文本的自定义人群快照（标注运营输入，不是调研数据）。</p>}
    <div className="flex flex-wrap items-center gap-2">
      <button type="submit" className="btn-primary" data-testid={`${idPrefix}-submit`} disabled={blocked}>{busy ? '正在保存…' : submitLabel}</button>
      <button type="button" className="btn-secondary" data-testid={`${idPrefix}-cancel`} disabled={busy} onClick={onCancel}>取消</button>
    </div>
    <p className="text-[11px] leading-4 text-ink-tertiary">
      标题、正文与编号公式不在此生成。保存后仅更新本条策划；校验失败会保留这里的输入并显示原因。
    </p>
  </form>;
}
