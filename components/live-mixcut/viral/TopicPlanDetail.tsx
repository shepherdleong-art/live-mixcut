/**
 * 工单 09：右栏「本条选题详情」展示（纯展示组件）。
 * 从 TopicPlanningPanel 拆出：只渲染选中计划的策划/依据/候选/限制风险/来源版本；
 * 不持有点击通道、加载/轮询状态——编辑、素材定位通过回调交回容器。
 */
import type { ViralTopicPlanItemView, ViralTopicPlanView } from '@/lib/live-mixcut/viral/topic-plan-store';
import { formatFingerprint, formatFrameList, formatTimeList, topicPlanReadinessClass, type TopicPlanReadiness } from './topic-planning-model';
import type { PlanningPointOption } from './TopicPlanningSettings';

export interface TopicPlanDetailProps {
  plan: ViralTopicPlanItemView;
  readiness: TopicPlanReadiness;
  view: ViralTopicPlanView;
  points: readonly PlanningPointOption[];
  editable: boolean;
  /** 有请求在飞（busyAction !== null）时禁用编辑入口。 */
  busy: boolean;
  onEdit: (plan: ViralTopicPlanItemView) => void;
  onLocateCandidate?: (plan: ViralTopicPlanItemView, candidate: ViralTopicPlanItemView['candidates'][number], index: number) => void;
}

export default function TopicPlanDetail({
  plan, readiness, view, points, editable, busy, onEdit, onLocateCandidate,
}: TopicPlanDetailProps) {
  const readinessClass = topicPlanReadinessClass;
  const planIndex = view.plans.findIndex(item => item.id === plan.id);
  const primaryTitle = plan.selectedFacts.find(fact => fact.factId === plan.primaryPointId)?.title
    ?? points.find(point => point.id === plan.primaryPointId)?.title ?? plan.primaryPointId;
  const auxiliaryTitles = plan.auxiliaryPointIds.map(id => plan.selectedFacts.find(fact => fact.factId === id)?.title
    ?? points.find(point => point.id === id)?.title ?? id);
  const originLabel = plan.audienceSourceLabel ?? view.labels.audienceSource[plan.audience.source];
  return <div className="min-w-0 space-y-2.5" data-testid="planning-detail" data-plan-id={plan.id}>
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <h3 className="text-sm font-semibold text-ink">选题详情 · 第 {planIndex + 1} 条</h3>
        <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className={`rounded-full border px-1.5 py-0.5 ${readinessClass(readiness.state)}`} data-testid="planning-detail-readiness">{readiness.label}</span>
          <span className="rounded-full border border-hairline bg-surface-subtle px-1.5 py-0.5 text-ink-secondary">{plan.sourceLabel ?? view.labels.planSource[plan.source]}</span>
          {plan.locked && <span className="rounded-full border border-hairline bg-surface-subtle px-1.5 py-0.5 text-ink-secondary">已锁定</span>}
          {plan.editedByOperator && <span className="rounded-full border border-hairline bg-surface-subtle px-1.5 py-0.5 text-ink-secondary">人工修改</span>}
        </p>
      </div>
      <button type="button" className="btn-secondary text-xs" data-testid="planning-edit-open" data-focus-key={`plan-edit-open:${plan.id}`}
        disabled={!editable || busy} onClick={() => onEdit(plan)}>编辑本条</button>
    </div>
    {!readiness.ready && <div role="note" data-testid="planning-detail-blocked-reason" className="rounded-lg border border-warn/40 bg-warn/5 p-2 text-[11px] text-warn">
      <p className="font-medium">未就绪原因（不纳入「全部已就绪」写稿范围）：</p>
      <ul className="mt-0.5 list-disc space-y-0.5 pl-4">{(readiness.reasons.length ? readiness.reasons : ['依据不足']).slice(0, 6).map((reason, index) => <li key={index} className="break-words">{reason}</li>)}</ul>
    </div>}
    {readiness.ready && readiness.state === 'text_only' && readiness.reasons.length > 0 && <div role="note" data-testid="planning-detail-text-only-note" className="rounded-lg border border-ok/40 bg-ok/5 p-2 text-[11px] text-ink-secondary">
      <p className="font-medium text-ok">仅文字依据可写（无实拍演示）</p>
      <ul className="mt-0.5 list-disc space-y-0.5 pl-4">{readiness.reasons.slice(0, 6).map((reason, index) => <li key={index} className="break-words">{reason}</li>)}</ul>
    </div>}
    {plan.stale && <div role="note" data-testid="planning-detail-stale" className="space-y-0.5 rounded-lg border border-warn/40 bg-warn/5 p-2 text-[11px] text-warn">
      <p className="font-medium">本条依据已过期/待核对（快照保留，不自动改写）：</p>
      <ul className="list-disc space-y-0.5 pl-4">{plan.staleReasons.map((reason, index) => <li key={index} className="break-words">{reason}</li>)}</ul>
    </div>}
    <dl className="grid gap-x-3 gap-y-1.5 text-xs sm:grid-cols-[5.5em_minmax(0,1fr)]">
      <dt className="text-ink-tertiary">买家问题</dt>
      <dd className="min-w-0 break-words font-medium text-ink" data-testid="planning-detail-question">{plan.buyerQuestion}</dd>
      <dt className="text-ink-tertiary">生活场景</dt>
      <dd className="min-w-0 break-words text-ink-secondary" data-testid="planning-detail-scene">{plan.scene}</dd>
      <dt className="text-ink-tertiary">痛点/顾虑</dt>
      <dd className="min-w-0 break-words text-ink-secondary" data-testid="planning-detail-pain">{plan.painPoint}</dd>
      <dt className="text-ink-tertiary">切入角度</dt>
      <dd className="min-w-0 break-words text-ink-secondary" data-testid="planning-detail-angle">{plan.angle}</dd>
      <dt className="text-ink-tertiary">目标人群</dt>
      <dd className="min-w-0 break-words text-ink-secondary" data-testid="planning-detail-audience">{plan.audience.name} · {originLabel}</dd>
      <dt className="text-ink-tertiary">主卖点</dt>
      <dd className="min-w-0 break-words text-ink-secondary" data-testid="planning-detail-primary">{primaryTitle}</dd>
      <dt className="text-ink-tertiary">辅助卖点</dt>
      <dd className="min-w-0 break-words text-ink-secondary">{auxiliaryTitles.length ? auxiliaryTitles.join('、') : '—'}</dd>
      <dt className="text-ink-tertiary">如何解决</dt>
      <dd className="min-w-0 break-words text-ink-secondary" data-testid="planning-detail-solves">{plan.howProductSolves}</dd>
      <dt className="text-ink-tertiary">消费者利益</dt>
      <dd className="min-w-0 break-words text-ink-secondary" data-testid="planning-detail-benefit">{plan.benefit}</dd>
      <dt className="text-ink-tertiary">平台/模板</dt>
      <dd className="min-w-0 break-words text-ink-secondary" data-testid="planning-detail-template">{plan.platform} · {plan.template.name || plan.template.scriptCode} · {plan.template.title} · 声音 {plan.voiceModeLabel ?? view.labels.voiceMode[plan.voiceMode]}</dd>
    </dl>

    <details className="rounded-lg border border-hairline bg-surface-subtle p-2 text-xs" data-testid="planning-audience-basis" open>
      <summary className="cursor-pointer font-medium text-ink">人群依据（商品原文事实 → 卖点 → 实拍依据 → 推测 → 不确定）</summary>
      <ol className="mt-1.5 space-y-1.5 pl-4 text-[11px] leading-4 text-ink-secondary" style={{ listStyle: 'decimal' }}>
        <li><span className="font-medium text-ink">商品原文事实：</span>
          {plan.selectedFacts.length > 0
            ? plan.selectedFacts.map(fact => fact.evidenceQuote || fact.factText).filter(Boolean).join('；')
            : '—'}
        </li>
        <li><span className="font-medium text-ink">卖点：</span>{primaryTitle}</li>
        <li><span className="font-medium text-ink">实拍依据：</span>
          {plan.candidates.length > 0 ? plan.candidates.map(candidate => candidate.materialCode).join('、') : '暂无已验证候选画面'}
          {plan.footage.some(item => item.status === 'review') ? '；另有待核对画面' : ''}
          {plan.footage.some(item => item.status === 'pending') ? '；部分要求待对照' : ''}
        </li>
        <li><span className="font-medium text-ink">推测（创作假设，不是调研/订单/使用经历）：</span>
          {plan.audience.name} · {plan.audience.reasoning || `${plan.scene}；${plan.painPoint}`}
        </li>
        <li><span className="font-medium text-ink">不确定：</span>
          {plan.audience.uncertainties.length || plan.uncertainties.length
            ? [...new Set([...plan.audience.uncertainties, ...plan.uncertainties])].join('；')
            : '—'}
        </li>
      </ol>
      <p className="mt-1.5 break-words text-[11px] text-ink-tertiary">{plan.audience.hypothesisNote}</p>
      {plan.audience.uncertainties.length > 0 && <p className="mt-0.5 break-words text-[11px] text-warn">人群不确定项：{plan.audience.uncertainties.join('；')}</p>}
    </details>

    <section className="space-y-1.5" aria-label="选中事实与原文依据">
      <h4 className="text-xs font-semibold text-ink">选中事实与原文依据（{plan.selectedFacts.length} 条）</h4>
      {plan.selectedFacts.length === 0 && <p className="text-[11px] text-ink-secondary">没有事实引用（快照可能来自旧数据）。</p>}
      <ul className="space-y-1.5" data-testid="planning-selected-facts">
        {plan.selectedFacts.map(fact => <li key={fact.factId} className="rounded-lg border border-hairline bg-surface-subtle p-2 text-[11px] leading-4 text-ink-secondary" data-testid={`planning-fact-${fact.factId}`}>
          <p className="font-medium text-ink">{fact.title}
            {fact.factId === plan.primaryPointId && <span className="ml-1 rounded-full border border-accent/40 bg-accent/5 px-1.5 py-0.5 text-[10px] text-accent">主卖点</span>}
          </p>
          <p className="mt-0.5 break-words">卖点事实：{fact.factText || '—'}</p>
          {fact.detail && <p className="mt-0.5 break-words">说明：{fact.detail}</p>}
          <p className="mt-0.5 break-words">商品原文依据：{fact.evidenceQuote || '—'}</p>
          {fact.limits.length > 0 && <ul className="mt-0.5 space-y-0.5 text-warn">
            {fact.limits.map((limit, index) => <li key={index} className="break-words">限定：{limit.text}</li>)}
          </ul>}
          {fact.evidenceRefs.length > 0 && <p className="mt-0.5 break-words text-ink-tertiary">详情页位置：{fact.evidenceRefs.map(ref => `第 ${(ref.pageIndex ?? 0) + 1} 页${ref.tileRef ? ` ${ref.tileRef}` : ''}`).join('、')}</p>}
          <p className="mt-0.5 break-words text-ink-tertiary">来源：卖点库第 {fact.libraryRevision} 版{fact.evidenceGate ? ` · 核验 ${fact.evidenceGate}` : ''}{fact.riskLevel ? ` · 风险 ${fact.riskLevel}` : ''}</p>
        </li>)}
      </ul>
    </section>

    <section className="space-y-1.5" aria-label="候选实拍与限制风险">
      <h4 className="text-xs font-semibold text-ink">候选实拍（{plan.candidates.length} 段，仅配镜线索，不是最终配镜）</h4>
      {plan.candidates.length === 0 && <p className="rounded-lg border border-warn/30 bg-warn/5 p-2 text-[11px] leading-4 text-ink-secondary" data-testid="planning-candidates-empty">
        暂无已验证候选镜头。{plan.boundary.textOnlyNote || plan.boundary.note}
      </p>}
      {plan.candidates.map((candidate, index) => <div key={`${candidate.assetId}:${candidate.requirementId}:${candidate.materialCode}`} className="rounded-lg border border-hairline bg-surface-subtle p-2 text-[11px] leading-4 text-ink-secondary" data-testid={`planning-candidate-${candidate.materialCode}-${index}`}>
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-ink">{candidate.materialCode}</span>
          <span className="break-all text-ink-secondary">{candidate.fileName}</span>
          <span className="rounded-full border border-ok/40 bg-ok/10 px-1.5 py-0.5 text-[10px] text-ok">已验证候选</span>
          {onLocateCandidate && <button type="button" className="btn-secondary ml-auto px-2 py-0.5 text-[11px]"
            data-testid={`planning-candidate-locate-${candidate.materialCode}-${index}`}
            data-focus-key={`plan-candidate:${plan.id}:${candidate.materialCode}:${index}`}
            onClick={() => onLocateCandidate(plan, candidate, index)}>看镜头 / 回素材库核对</button>}
        </div>
        <p className="mt-1 break-words">图号 {formatFrameList(candidate.evidenceFrames)} · 原片时间 {formatTimeList(candidate.evidenceTimesUs)}
          {candidate.usableEvidenceFrames.length ? ` · 有效片段内可用图号 ${formatFrameList(candidate.usableEvidenceFrames)}（${formatTimeList(candidate.usableEvidenceTimesUs)}）` : ''}
        </p>
        <p className="mt-0.5 break-words">主体 {candidate.subject || '—'} · 部位 {candidate.part || '—'} · 方向 {candidate.direction || '—'} · 动作 {candidate.observedAction || '—'} · 结果 {candidate.result || '—'}</p>
        <p className="mt-0.5 break-words">支持：{candidate.supportReasons.join('；') || '—'}；原因：{candidate.reasons.join('；') || '—'}</p>
        <p className="mt-0.5 break-words text-ink-tertiary">来源：{candidate.sourceName} · {candidate.sourceHealth}{candidate.sourcePath ? ` · ${candidate.sourcePath}` : ''} · 平台 {candidate.platforms.join('、') || '—'} · 证据版本 {candidate.evidenceVersion}</p>
      </div>)}
      {plan.footage.filter(item => item.status !== 'candidate' && item.status !== 'rejected').length > 0 && <div className="space-y-1 rounded-lg border border-hairline bg-surface p-2 text-[11px] text-ink-secondary" data-testid="planning-footage-gaps">
        <p className="font-medium text-ink">未形成候选的依据 / 风险</p>
        <ul className="space-y-1">
          {plan.footage.filter(item => item.status !== 'candidate' && item.status !== 'rejected').map((item, index) => <li key={`${item.factId}:${item.requirementId ?? 'none'}:${item.materialCode ?? 'none'}:${index}`} className="break-words">
            <span className="rounded-full border border-hairline px-1.5 py-0.5 text-[10px]">{item.status === 'review' ? '待核对' : item.status === 'missing' ? '缺镜' : item.status === 'pending' ? '待对照' : item.status === 'info_only' ? '仅资料' : item.status === 'unmapped' ? '未映射' : item.status}</span>
            {' '}{item.requirementText ? `${item.requirementText}：` : ''}{[...item.uncertainReasons, ...item.reasons, ...item.opposeReasons].filter(Boolean).slice(0, 3).join('；') || '证据不足或尚未对照'}
            {item.requirementId ? `${item.requirementId} · ` : ''}{item.factTitle || ''}
          </li>)}
        </ul>
      </div>}
      <div className="rounded-lg border border-hairline bg-surface p-2 text-[11px] leading-4 text-ink-secondary" data-testid="planning-boundary">
        <p><span className="font-medium text-ink">可讲范围：</span>{plan.boundary.canClaimDemo ? '已有候选画面，可按候选要求的主体/方向/动作说明；未命中或不确定的部分不冒充已拍。' : (plan.boundary.textOnlyNote || '不能声称已实拍演示，仅可写有事实依据的文字说明或补拍。')}</p>
        <p className="mt-0.5"><span className="font-medium text-ink">边界说明：</span>{plan.boundary.note}</p>
        {plan.boundary.needsShoot && <p className="mt-0.5 text-warn">需要补拍或核实对应画面，不能写成已演示。</p>}
        {plan.uncertainties.length > 0 && <div className="mt-0.5">
          <p className="font-medium text-ink">不确定项：</p>
          <ul className="list-disc space-y-0.5 pl-4">{plan.uncertainties.slice(0, 8).map((item, index) => <li key={index} className="break-words">{item}</li>)}</ul>
        </div>}
      </div>
      <details className="rounded-lg border border-hairline bg-surface p-2 text-[11px] text-ink-secondary" data-testid="planning-source-version">
        <summary className="cursor-pointer font-medium text-ink">来源与版本</summary>
        <dl className="mt-1 grid gap-x-2 gap-y-0.5 sm:grid-cols-[6em_minmax(0,1fr)]">
          <dt className="text-ink-tertiary">卖点库</dt><dd className="break-all">{plan.snapshots.libraryId ?? '—'}（第 {plan.snapshots.libraryRevision} 版）</dd>
          <dt className="text-ink-tertiary">素材修订</dt><dd>{plan.snapshots.materialRevision} · 范围指纹 {formatFingerprint(plan.snapshots.materialScopeFingerprint)}</dd>
          <dt className="text-ink-tertiary">输入指纹</dt><dd className="break-all">{formatFingerprint(plan.snapshots.inputFingerprint)}</dd>
          <dt className="text-ink-tertiary">摘要/要求</dt><dd className="break-all">{formatFingerprint(plan.snapshots.summaryFingerprint)} / {formatFingerprint(plan.snapshots.requirementsFingerprint)}</dd>
          <dt className="text-ink-tertiary">生成来源</dt><dd className="break-words">{plan.generation ? `AI 建议 · 运行 ${plan.generation.runId} · 提示词 ${plan.generation.promptVersion}${plan.generation.model ? ` · 模型 ${plan.generation.model.name}` : ''}` : '人工新增/修改'}</dd>
          <dt className="text-ink-tertiary">更新</dt><dd className="break-all">{plan.updatedAt}</dd>
        </dl>
      </details>
    </section>
  </div>;
}
