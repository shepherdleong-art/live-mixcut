import {
  COMBINED_VISUAL_BOUNDARY_METHOD,
  videoBoundaryLabel,
  type StoredVideoEffectiveBoundaryVersion,
  type VideoAutomaticBoundaryEdge,
  type VideoAutomaticBoundaryEdgeSource,
  type VideoAutomaticBoundaryEdgeStatus,
} from '../../media-core/effective-boundary-policy.ts';
import type { VideoEffectiveBoundary } from '../../media-core/adapters/video-analysis.ts';
import {
  isCurrentLunaFinalMethod,
  lunaFinalMethodIssue,
} from '../../media-core/luna-boundary/final-method.ts';
import type { FormulaMaterialRangeStatus } from './material-view.ts';

export type FormulaBoundaryVersion = StoredVideoEffectiveBoundaryVersion | null;

const EDGE_SOURCE_LABELS: Record<VideoAutomaticBoundaryEdgeSource | 'manual', string> = {
  manual: '人工设定',
  filming_command: '现场口令',
  visual_review_inset: 'AI 画面判断',
  asr_cleaned: '口播原声',
};

const EDGE_STATUS_LABELS: Record<VideoAutomaticBoundaryEdgeStatus, string> = {
  resolved: '已确定',
  pending: '未定好',
  failed: '失败',
};

const VERSION_LABELS: Record<StoredVideoEffectiveBoundaryVersion, string> = {
  luna_boundary_facts: '自动识别（新版）',
  legacy_filming_commands: '旧版现场口令／首尾裁剪',
  legacy_visual: '旧版画面边界',
  unknown: '无法识别的边界版本',
};

export function formulaBoundaryVersionLabel(version: FormulaBoundaryVersion): string {
  return version ? VERSION_LABELS[version] : '没有持久化边界';
}

export function formulaBoundaryEdgeLabel(
  edge: VideoAutomaticBoundaryEdge | null | undefined,
  manual = false,
): string {
  if (manual) return `${EDGE_SOURCE_LABELS.manual} · ${EDGE_STATUS_LABELS.resolved}`;
  if (!edge) return '尚无来源';
  const source = edge.reference?.method === COMBINED_VISUAL_BOUNDARY_METHOD ? '画面分析' : EDGE_SOURCE_LABELS[edge.source];
  return `${source} · ${EDGE_STATUS_LABELS[edge.status]}`;
}

export function formulaBoundaryHeadline(input: {
  boundary: VideoEffectiveBoundary | null;
  version: FormulaBoundaryVersion;
  issues: readonly string[];
  analysisPresent: boolean;
  analysisLegacy: boolean;
  manualStatus: FormulaMaterialRangeStatus;
}): string {
  const { boundary, version, issues, analysisPresent, analysisLegacy, manualStatus } = input;
  if (manualStatus === 'current') {
    return '人工有效片段已生效';
  }
  if (!boundary && !analysisPresent) return '尚无画面分析，需分析或人工设置有效片段';
  if (!boundary && analysisLegacy) return '旧方法画面观察；新边界尚未完成';
  if (version === 'unknown') return '无法识别边界版本，请重新分析或人工设置';
  if (version === 'luna_boundary_facts' && boundary?.automaticFacts
    && !isCurrentLunaFinalMethod(boundary.automaticFacts.cacheIdentity.method)) {
    return 'Luna 边界为旧版最终方法，需重新分析或人工设置';
  }
  if (version === 'luna_boundary_facts' && issues.length) return 'Luna 边界事实损坏，请重新分析或人工设置';
  if (!boundary) return '尚无持久化有效片段';
  if (version === 'legacy_visual' || version === 'legacy_filming_commands') {
    return `旧版自动边界 · ${videoBoundaryLabel(boundary)}`;
  }
  return videoBoundaryLabel(boundary);
}

/** 面向界面的秒数展示：最多保留 2 位小数并去掉末尾 0，避免出现 8.553333 秒。 */
export function formatBoundarySeconds(us: number | null | undefined): string {
  if (us === null || us === undefined || !Number.isFinite(us)) return '';
  return (us / 1_000_000).toFixed(2).replace(/\.?0+$/, '');
}

export function formatBoundaryRange(
  range: { startUs: number; endUs: number } | null | undefined,
  separator = ' – ',
): string {
  if (!range) return '未完成';
  return `${formatBoundarySeconds(range.startUs)}${separator}${formatBoundarySeconds(range.endUs)} 秒`;
}

/** 把面向算法与验收的底层边界日志转成剪辑师可读的中文说明。 */
export function humanizeBoundaryDetail(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;

  const formalEdge = text.match(
    /^模型端点未给出可精确到帧的数值；已按明确观察到的 formal 状态(起点|终点)保守取\s*([\d.]+)s(?:，原始响应保留)?$/,
  );
  if (formalEdge) {
    const sec = Number(formalEdge[2]);
    const formatted = Number.isFinite(sec) ? sec.toFixed(2).replace(/\.?0+$/, '') : formalEdge[2];
    return `自动复核未给出精确到帧的${formalEdge[1]}，已按稳定画面边界保守取 ${formatted} 秒`;
  }

  const boundedEdge = text.match(
    /^模型端点不确定；已按相邻清晰状态保守定在\s*([\d.]+)s(?:，.*)?$/,
  );
  if (boundedEdge) {
    const sec = Number(boundedEdge[1]);
    const formatted = Number.isFinite(sec) ? sec.toFixed(2).replace(/\.?0+$/, '') : boundedEdge[1];
    return `自动复核在过渡帧处不确定，已按相邻清晰画面保守取 ${formatted} 秒`;
  }

  const timeoutMatch = text.match(/视频流(?:时长)?取证超时（(\d+)ms）/);
  if (timeoutMatch) {
    const secs = Math.max(1, Math.round(Number(timeoutMatch[1]) / 1000));
    return `读取原片时间超时（超过 ${secs} 秒），没能完成画面扫描`;
  }
  if (text.includes('原片时间核验失败')) {
    return text.replace(/^Luna\s*原片时间核验失败：?/, '读取原片失败：');
  }
  if (text === '缺少完整 Luna 粗定位证据' || text === '缺少连续有效片段的画面证据' || text === 'Luna 粗定位未返回结果') {
    return '画面扫描未完成，没能定出可用开头和结尾';
  }
  if (text.startsWith('模型粗定位状态为 uncertain')) {
    return '初步扫描拿不准开头和结尾，需要进一步确认';
  }
  if (text.startsWith('模型粗定位状态为 no_usable')) {
    return '画面里没有找到明确的正式拍摄段落';
  }
  if (text === '模型明确表示端点无法确定，未生成默认范围') {
    return 'AI 看画面拿不准这里的切换点，需手动确认或使用全片';
  }
  if (text.startsWith('模型返回 trim，但拟选时间') || text.startsWith('模型返回 keep_edge，但拟选时间')) {
    return 'AI 对画面切换点的判断前后不一致，需手动确认或使用全片';
  }
  if (text.startsWith('口播身份不明确')) {
    return '还没确认是不是口播镜头；可改成画面镜头，或直接使用全片';
  }
  if (text === '自动边界事实状态为 needs_evidence') {
    return '自动识别没能定出完整开头和结尾';
  }
  if (text === '自动边界事实状态为 needs_manual') {
    return '自动裁剪后保留画面太短，需要手动设定或使用全片';
  }
  if (text === '自动边界事实状态为 failed') {
    return '自动识别执行失败，可重试、手动设定或直接使用全片';
  }
  if (text === '入点复核未完成' || text === '入点复核未返回结果') return '开头还没定好';
  if (text === '出点复核未完成' || text === '出点复核未返回结果') return '结尾还没定好';
  if (text === '等待端点合成') return '等待开头和结尾都定好后再汇总';
  if (text === '原声识别失败，需补实际台词时间，可重试') return '口播原声识别失败，可重试或手动设定片段';
  if (text === '已确认口播但没有正式 ASR 台词') return '没识别到口播台词，请检查是不是画面镜头，或手动设定片段';
  if (text === '清洗后没有正式台词，只剩倒数或口令') return '这段声音只有倒数或口令、没有口播台词，可改成画面镜头或手动设定片段';
  if (text.startsWith('口播身份已变化')) return '镜头类型已改动，旧自动分析结果已过期';
  if (text.startsWith('人工有效片段修订已变化')) return '手动片段已改动，旧自动分析记录已过期';
  if (text.startsWith('计划台词已变化')) return '计划台词已改动，旧自动分析结果已过期';
  if (text.startsWith('ASR 证据版本已变化')) return '原声识别结果已更新，旧自动分析结果已过期';
  if (text.startsWith('边界输入方法版本已变化')) return '分析规则已升级，旧自动分析结果已过期';

  return text
    .replace(/\bformal\b/g, '正式拍摄')
    .replace(/\bsetup\b/g, '起幅准备')
    .replace(/\brelease\b/g, '收尾')
    .replace(/\buncertain\b/g, '不确定')
    .replace(/\bneeds_evidence\b/g, '待确认')
    .replace(/\bneeds_manual\b/g, '需手动设定');
}

/** 去重并整理边界说明列表；已有更具体原因时，省略笼统提示。 */
export function humanizeBoundaryDetails(items: readonly string[]): string[] {
  const mapped: string[] = [];
  for (const item of items) {
    const humanized = humanizeBoundaryDetail(item);
    if (humanized && !mapped.includes(humanized)) mapped.push(humanized);
  }
  if (mapped.length > 1) {
    return mapped.filter(item =>
      item !== '自动识别没能定出完整开头和结尾'
      && item !== '画面扫描未完成，没能定出可用开头和结尾');
  }
  return mapped;
}

/** 把一条未完成的自动边界事实总结成剪辑师一眼能懂的原因。 */
export function summarizeIncompleteBoundaryFacts(facts: NonNullable<VideoEffectiveBoundary['automaticFacts']>): string[] {
  if (facts.route === 'unknown') {
    return ['还没确认是不是口播镜头；可把镜头类型改成「画面镜头」，或直接使用全片'];
  }
  const startEdge = facts.edges.start;
  const endEdge = facts.edges.end;
  const startResolved = startEdge.status === 'resolved' && startEdge.basisUs !== null;
  const endResolved = endEdge.status === 'resolved' && endEdge.basisUs !== null;

  const describeResolvedEdge = (field: 'start' | 'end'): string => {
    const edge = field === 'start' ? startEdge : endEdge;
    const label = field === 'start' ? '开头' : '结尾';
    const cmd = field === 'start' ? facts.commands.start : facts.commands.end;
    const sec = formatBoundarySeconds(edge.finalUs ?? edge.basisUs);
    if (edge.source === 'filming_command' && cmd) {
      return `${label}已按口令「${cmd.text}」定在 ${sec} 秒`;
    }
    return `${label}已定在 ${sec} 秒`;
  };

  const describePendingEdge = (field: 'start' | 'end'): string => {
    const review = field === 'start' ? facts.startReview : facts.endReview;
    const edge = field === 'start' ? startEdge : endEdge;
    const label = field === 'start' ? '开头' : '结尾';
    const rawDetail = facts.coarseLocation.status === 'failed' && facts.coarseLocation.message
      ? facts.coarseLocation.message
      : review.message || edge.reason;
    const detail = rawDetail ? humanizeBoundaryDetail(rawDetail) : null;
    if (detail && detail !== `${label}还没定好`) {
      return detail.startsWith(label) ? detail : `${label}未定好（${detail}）`;
    }
    return `${label}还没定好`;
  };

  if (startResolved && !endResolved) {
    return [`${describeResolvedEdge('start')}；${describePendingEdge('end')}`];
  }
  if (!startResolved && endResolved) {
    return [`${describeResolvedEdge('end')}；${describePendingEdge('start')}`];
  }

  const raw: string[] = [];
  if (facts.failure?.message) raw.push(facts.failure.message);
  const coarseMsg = facts.coarseLocation.message?.trim() ?? '';
  if (facts.coarseLocation.status === 'failed' && coarseMsg) {
    raw.push(coarseMsg);
  } else if (facts.coarseLocation.status === 'pending' && coarseMsg) {
    raw.push(coarseMsg);
  }
  if (facts.startReview.status === 'uncertain' || facts.startReview.status === 'failed') {
    const startMsg = facts.startReview.message?.trim() ?? '';
    if (startMsg && startMsg !== coarseMsg) {
      const detail = humanizeBoundaryDetail(startMsg);
      if (detail) raw.push(detail.startsWith('开头') ? detail : `开头：${detail}`);
    }
  }
  if (facts.endReview.status === 'uncertain' || facts.endReview.status === 'failed') {
    const endMsg = facts.endReview.message?.trim() ?? '';
    if (endMsg && endMsg !== coarseMsg) {
      const detail = humanizeBoundaryDetail(endMsg);
      if (detail) raw.push(detail.startsWith('结尾') ? detail : `结尾：${detail}`);
    }
  }
  if (raw.length === 0) raw.push(...facts.pendingReasons);
  const humanized = humanizeBoundaryDetails(raw);
  return humanized.length > 0 ? humanized : ['自动识别没能定出可用开头和结尾'];
}

export interface FormulaBoundaryUserSummary {
  tone: 'ok' | 'info' | 'warn';
  title: string;
  subtitle: string;
}

/** 面向剪辑师的 2 行结论：先说清楚当前生效范围与来源，避免把底层状态机直接铺在主界面。 */
export function formulaBoundaryUserSummary(input: {
  boundary: VideoEffectiveBoundary | null;
  version: FormulaBoundaryVersion;
  issues: readonly string[];
  analysisPresent: boolean;
  analysisLegacy: boolean;
  manualStatus: FormulaMaterialRangeStatus;
  manualRange?: { startUs: number; endUs: number } | null;
  usableRange?: { startUs: number; endUs: number } | null;
}): FormulaBoundaryUserSummary {
  const {
    boundary, version, issues, analysisPresent, analysisLegacy, manualStatus, manualRange, usableRange,
  } = input;

  if (manualStatus === 'current') {
    const active = manualRange ?? usableRange ?? null;
    const activeText = active ? formatBoundaryRange(active) : '';
    const alignedDiffers = Boolean(
      manualRange && usableRange
      && (formatBoundarySeconds(manualRange.startUs) !== formatBoundarySeconds(usableRange.startUs)
        || formatBoundarySeconds(manualRange.endUs) !== formatBoundarySeconds(usableRange.endUs)),
    );
    const alignedNote = alignedDiffers && usableRange
      ? `（成片按完整帧取用 ${formatBoundaryRange(usableRange)}）`
      : '';
    return {
      tone: 'ok',
      title: activeText ? `当前按人工设定生效：${activeText}${alignedNote}` : '当前按人工设定生效',
      subtitle: '预览和成片都以你手动设定的范围为准，不受自动分析结果影响。',
    };
  }

  if (!boundary && !analysisPresent) {
    return {
      tone: 'warn',
      title: '尚未完成自动分析',
      subtitle: '可直接拖动上方把手手动设定有效片段，或关闭后点击「分析素材」。',
    };
  }

  if (!boundary && analysisLegacy) {
    return {
      tone: 'warn',
      title: '旧版画面分析未包含自动片段',
      subtitle: '画面说明仍保留，可直接拖动上方把手手动设定，或关闭后重新分析。',
    };
  }

  if (version === 'unknown') {
    return {
      tone: 'warn',
      title: '旧记录无法识别，暂未生效',
      subtitle: '可直接拖动上方把手手动设定有效片段，或关闭后重新分析。',
    };
  }

  const facts = boundary?.automaticFacts ?? null;
  if (version === 'luna_boundary_facts' && facts && !isCurrentLunaFinalMethod(facts.cacheIdentity.method)) {
    return {
      tone: 'warn',
      title: '自动识别为旧版结果，需要更新',
      subtitle: '可直接拖动上方把手手动设定，或关闭后重新分析。',
    };
  }

  if (version === 'luna_boundary_facts' && issues.length > 0) {
    return {
      tone: 'warn',
      title: '自动识别记录不完整，暂未生效',
      subtitle: '可直接拖动上方把手手动设定有效片段，或关闭后重新分析。',
    };
  }

  if (version === 'legacy_visual' || version === 'legacy_filming_commands') {
    const rangeLabel = usableRange ? `：${formatBoundaryRange(usableRange)}` : '';
    return {
      tone: 'warn',
      title: `当前为旧版自动片段${rangeLabel}`,
      subtitle: '可继续预览，但正式生成前建议重新分析，或直接手动微调后保存。',
    };
  }

  if (facts) {
    if (facts.status === 'complete' && (facts.renderRangeUs ?? usableRange)) {
      const activeRange = usableRange ?? facts.renderRangeUs!;
      const combined = facts.coarseLocation.method === COMBINED_VISUAL_BOUNDARY_METHOD;
      const routeNote: Record<typeof facts.route, string> = {
        speech_asr: '依据识别到的口播原声起止自动裁切。',
        non_speech_visual_inset: combined ? '依据画面判断和端点取段规则确定。' : '依据画面复核结果，首尾各向内保留 1 秒。',
        non_speech_commands: '依据拍摄现场的开拍／停拍口令自动裁切。',
        non_speech_mixed_commands: combined ? '结合现场口令与画面判断确定。' : '结合现场口令与画面复核结果确定。',
        unknown: '由自动分析确定；如需微调可直接拖动上方把手。',
      };
      const audioNote = facts.audio.status === 'failed'
        ? '（声音检查失败，可按需重试；画面结果可直接使用）'
        : facts.audio.status === 'unconfigured'
          ? '（未配置语音识别，仅使用画面判断）'
          : '';
      return {
        tone: 'info',
        title: `当前按自动识别生效：${formatBoundaryRange(activeRange)}`,
        subtitle: `${routeNote[facts.route]}${audioNote}`,
      };
    }

    const reasons = summarizeIncompleteBoundaryFacts(facts);
    const reasonText = reasons.length > 0 ? `${reasons.slice(0, 2).join('；')}。` : '';
    if (facts.status === 'needs_manual') {
      return {
        tone: 'warn',
        title: '这段素材需要手动选片段',
        subtitle: `${reasonText}可直接点「使用全片」，或拖动上方把手选好后保存。`,
      };
    }
    if (facts.status === 'failed') {
      return {
        tone: 'warn',
        title: '自动识别未成功',
        subtitle: `${reasonText}可直接点「使用全片」、手动拖动上方把手，或关闭后重试。`,
      };
    }
    return {
      tone: 'warn',
      title: '还没自动定好开头或结尾',
      subtitle: `${reasonText}可直接点「使用全片」、拖动上方把手手动设定，或关闭后重试。`,
    };
  }

  if (!boundary || boundary.status === 'incomplete') {
    const reasons = humanizeBoundaryDetails(boundary?.corrections ?? []);
    const reasonText = reasons.length > 0 ? `原因：${reasons.slice(0, 2).join('；')}。` : '';
    return {
      tone: 'warn',
      title: '自动识别未完成，暂未生成有效片段',
      subtitle: `${reasonText}可直接拖动上方把手手动设定，或关闭后重新分析。`,
    };
  }

  return {
    tone: 'info',
    title: usableRange ? `当前按自动识别生效：${formatBoundaryRange(usableRange)}` : videoBoundaryLabel(boundary),
    subtitle: '如需调整，可直接拖动上方把手后保存。',
  };
}

export function formulaBoundaryGapMessages(input: {
  boundary: VideoEffectiveBoundary | null;
  version: FormulaBoundaryVersion;
  issues: readonly string[];
  analysisPresent: boolean;
  analysisLegacy: boolean;
  manualStatus: FormulaMaterialRangeStatus;
  manualIssue: string | null;
}): string[] {
  const messages: string[] = [];
  if (input.manualIssue) messages.push(input.manualIssue);
  if (input.manualStatus === 'current') return messages;
  if (!input.boundary && !input.analysisPresent) {
    messages.push('画面分析尚未完成；保存说明或人工片段不会代替分析');
    return messages;
  }
  if (!input.boundary && input.analysisLegacy) {
    messages.push('旧方法的有效片段已停用；说明和缓存观察仍保留，可重新分析或人工设置');
    return messages;
  }
  const facts = input.boundary?.automaticFacts;
  if (input.version === 'unknown') {
    messages.push('无法识别已保存的边界版本；为安全起见不把它当成完整范围，可重新分析或人工设置');
    return messages;
  }
  if (input.version === 'luna_boundary_facts' && input.issues.length) {
    const methodIssue = facts ? lunaFinalMethodIssue(facts.cacheIdentity.method) : null;
    if (methodIssue) {
      messages.push(methodIssue);
      return [...new Set(messages)];
    }
    messages.push(`Luna 边界事实未通过校验：${input.issues.join('；')}`);
    return messages;
  }
  if (facts) {
    if (facts.status === 'complete') return messages;
    messages.push(...summarizeIncompleteBoundaryFacts(facts));
    return [...new Set(messages)];
  }
  if (input.version === 'legacy_visual' || input.version === 'legacy_filming_commands') {
    messages.push('旧版自动结果可继续浏览，但没有完成本轮 Luna 复核；生成前请重新分析或人工设置');
    return messages;
  }
  if (!input.boundary) messages.push('尚无持久化有效片段；没有回退整片或旧首尾默认值');
  return [...new Set(messages)];
}
