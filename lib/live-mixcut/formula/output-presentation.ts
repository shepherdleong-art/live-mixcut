import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type Database from 'better-sqlite3';
import { BatchDomainError } from '../errors.ts';
import { buildLocalPointCues } from '../../media-core/packaging-cues.ts';
import { buildPackagingVars, parsePackagingConfig } from '../../media-core/packaging-vars.ts';
import { FINAL_EDIT_INTRO_DURATION_US } from '../../media-core/render-contract.ts';
import type { FormulaGenerationRequest } from './generation.ts';
import { parseFormulaProductionSettings } from './production-settings.ts';
import type { FormulaTimelineResult } from './timeline.ts';

export interface FormulaPresentationLocks { packaging: boolean; cover: boolean }

export function readFormulaPresentationLocks(value: unknown, legacyEditRevision = 0): FormulaPresentationLocks {
  if (value === undefined) return { packaging: legacyEditRevision > 0, cover: legacyEditRevision > 0 };
  if (!value || typeof value !== 'object' || !('packaging' in value) || !('cover' in value)
    || typeof value.packaging !== 'boolean' || typeof value.cover !== 'boolean') {
    throw new BatchDomainError('invalid_input', '包装与封面的锁定设置无效');
  }
  return { packaging: value.packaging, cover: value.cover };
}

function shortPoint(text: string): string {
  const head = text.split(/[与和、，,]/u)[0]?.trim() || text.trim();
  return [...head].slice(0, 12).join('');
}

const COVER_PRODUCT_WORDS = ['沙发', '单椅', '功能椅', '桌', '床', '柜', '椅', '凳'];

/** 模板标题常带一长串修饰；封面主标题压到 12 字内，优先保住产品词附近。 */
function shortenCoverPrimary(text: string): string {
  const chars = [...text];
  if (chars.length <= 12) return text;
  let noun = '';
  let index = -1;
  for (const candidate of COVER_PRODUCT_WORDS) {
    const at = text.lastIndexOf(candidate);
    if (at > index) { index = at; noun = candidate; }
  }
  if (index >= 0) {
    let start = Math.max(0, index - 6);
    const particle = text.slice(start, index).lastIndexOf('的');
    if (particle >= 0) start += particle + 1;
    const end = Math.min(chars.length, index + noun.length + 2);
    return [...text.slice(start, end)].slice(0, 12).join('');
  }
  return chars.slice(0, 12).join('');
}

/** 实拍混剪不关联项目：包装标题用任务里填的产品名；AI 脚本批次额外读卖点库与脚本标题。 */
export function captureFormulaPresentationProject(db: Database.Database, projectId: string, batchId?: string, scriptsSessionId?: string): {
  productName?: string; sellingPoints?: string[]; packagingTitle?: string; packagingSubtitle?: string;
  scriptTitles?: Record<string, string>; coverTitles?: Record<string, { primary: string; secondary: string }>;
} {
  const row = db.prepare('SELECT productName FROM live_mixcut_projects WHERE id = ?').get(projectId) as { productName: string } | undefined;
  const base = row?.productName.trim() ? { productName: row.productName.trim() } : {};
  try {
    const library = db.prepare(`SELECT id FROM live_mixcut_viral_selling_point_libraries
      WHERE projectId=? AND status='ready' ORDER BY revision DESC LIMIT 1`).get(projectId) as { id: string } | undefined;
    const points = library ? db.prepare(`SELECT title FROM live_mixcut_viral_selling_points
      WHERE libraryId=? AND checked=1 ORDER BY ordinal`).all(library.id) as Array<{ title: string }> : [];
    const sellingPoints = points.map(point => shortPoint(point.title)).filter(Boolean);
    const leather = points.map(point => point.title).find(title => title.includes('牛皮'));
    const packagingTitle = leather ? shortPoint(leather) : sellingPoints[0];
    const packagingSubtitle = sellingPoints.find(point => point !== packagingTitle);
    // 沿用 confirmViralScripts 的成片顺序。只读取本次确认的脚本，不混入历史写作批次。
    const scripts = batchId && scriptsSessionId
      ? db.prepare(`SELECT s.title,s.coverTitleJson FROM live_mixcut_viral_scripts s
          JOIN live_mixcut_viral_confirmations c ON c.runId=s.runId AND c.batchId=s.batchId
          WHERE s.batchId=? AND s.projectId=? AND c.scriptsSessionId=? AND s.status='ready' AND s.deleted=0
          AND json_type(s.arrangementJson,'$.film')='object' ORDER BY s.copyIndex,s.ordinal`)
        .all(batchId, projectId, scriptsSessionId) as Array<{ title: string; coverTitleJson: string | null }>
      : [];
    const scriptTitles = Object.fromEntries(scripts.map((script, index) => [String(index + 1), script.title?.trim() || '']));
    const coverTitles = Object.fromEntries(scripts.map((script, index) => {
      let parsed: { primary?: unknown; secondary?: unknown } | null = null;
      try { parsed = script.coverTitleJson ? JSON.parse(script.coverTitleJson) as { primary?: unknown; secondary?: unknown } : null; } catch { parsed = null; }
      const primary = typeof parsed?.primary === 'string' && parsed.primary.trim()
        ? [...parsed.primary.trim()].slice(0, 20).join('') : shortenCoverPrimary(script.title?.trim() || '');
      const secondary = typeof parsed?.secondary === 'string' && parsed.secondary.trim()
        ? [...parsed.secondary.trim()].slice(0, 16).join('') : '';
      return [String(index + 1), { primary, secondary }];
    }));
    return { ...base, sellingPoints, packagingTitle, packagingSubtitle, scriptTitles, coverTitles };
  } catch {
    return base;
  }
}

/** 封面优先用全景产品镜头（无人出镜的整体外观），不在第一个镜头的第一帧上偷懒。 */
function pickCoverAsset(request: FormulaGenerationRequest, planId: string, timeline: Extract<FormulaTimelineResult, { status: 'planned' }>) {
  const bindings = request.input.materialIndex.bindings;
  const notes = new Map(request.input.materialNotes.map(note => [note.source.assetId, note]));
  const wide = bindings.filter(binding => {
    const name = binding.sourceName ?? '';
    return /整体外观/u.test(name) && !/单人出镜|人物使用/u.test(name);
  });
  const candidates = wide.length ? wide : bindings.filter(binding => {
    const name = binding.sourceName ?? '';
    return /整体外观|全景/u.test(name) && !/单人出镜|人物使用/u.test(name);
  });
  if (candidates.length) {
    const index = createHash('sha256').update(String(planId)).digest().readUInt32BE(0) % candidates.length;
    const binding = candidates[index];
    const analysis = notes.get(binding.assetId)?.analysis;
    const duration = analysis?.durationUs ?? 0;
    const times = analysis?.coverFrameTimesUs ?? [];
    const timeUs = times.find(time => time > 0) ?? Math.round(duration * 0.4);
    return { assetId: binding.assetId, timeUs };
  }
  const bindingByAsset = new Map(bindings.map(binding => [binding.assetId, binding]));
  const noteByAsset = new Map(request.input.materialNotes.map(note => [note.source.assetId, note]));
  const score = (clip: (typeof timeline.duration.clips)[number]): number => {
    const binding = bindingByAsset.get(clip.assetId);
    const code = binding?.logicalCode ?? clip.logicalCode ?? '';
    const name = binding?.sourceName ?? '';
    const description = noteByAsset.get(clip.assetId)?.analysis?.description ?? '';
    let value = clip.hasSourceSpeech || /^VO/.test(code) ? 100 : 0;
    if (/单人出镜|人物使用|两人/u.test(name)) value += 8;
    if (/无人出镜/u.test(name)) value -= 8;
    if (/整体外观|全景/u.test(name)) value -= 6;
    if (/全景|整体/.test(description)) value -= 4;
    if (/^S/.test(code)) value -= 2;
    else if (/^P/.test(code)) value -= 1;
    return value;
  };
  const clip = [...timeline.duration.clips].sort((left, right) => score(left) - score(right))[0] ?? timeline.duration.clips[0];
  // 整条都是缺口的工作台草稿没有画面，封面留空；导出已被缺口拦截，不会用到空封面。
  if (!clip) return null;
  return { assetId: clip.assetId, timeUs: Math.round(clip.sourceInUs + (clip.sourceOutUs - clip.sourceInUs) * 0.4) };
}

function choose(request: Pick<FormulaGenerationRequest, 'seed'>, planId: string, kind: string, ids: string[]): string {
  if (!ids.length) throw new BatchDomainError('conflict', '已冻结的包装或封面候选为空，请重新核对制作设置');
  const index = createHash('sha256').update(JSON.stringify(['formula-presentation/1', request.seed, planId, kind]))
    .digest().readUInt32BE(0) % ids.length;
  return ids[index];
}

/** Explicit redraw. The caller owns the current-output transaction and edit-revision check. */
export function reassignFormulaPresentation(db: Database.Database, projectId: string, batchId: string,
  planId: string, outputVersionId: string, arrangement: Record<string, unknown>): boolean {
  const locks = readFormulaPresentationLocks(arrangement.presentationLocks, Number(arrangement.editRevision ?? 0));
  if (locks.packaging && locks.cover) return false;
  const row = db.prepare(`SELECT r.seed,r.inputJson FROM live_mixcut_formula_output_lineage v
    JOIN live_mixcut_formula_generation_requests r ON r.id=v.requestId
    WHERE v.outputVersionId=? AND v.planId=? AND r.projectId=? AND r.batchId=?`)
    .get(outputVersionId, planId, projectId, batchId) as { seed: string; inputJson: string } | undefined;
  if (!row) throw new BatchDomainError('conflict', '缺少这条成片的原制作设置，不能重新分配');
  const input = JSON.parse(row.inputJson) as FormulaGenerationRequest['input'];
  const production = parseFormulaProductionSettings(input.settings.settings.production);
  const packaging = parsePackagingConfig(arrangement.packaging);
  const cover = structuredClone(arrangement.cover ?? {}) as Record<string, unknown>;
  const presentation = { ...(arrangement.formulaPresentation as Record<string, unknown> ?? {}) };
  const before = JSON.stringify([packaging, cover]);
  const revision = Number(arrangement.editRevision ?? 0) + 1;
  const pick = (kind: string, ids: string[], current: unknown) =>
    choose(row, planId, `${kind}:reassign:${revision}`, ids.length > 1 ? ids.filter(id => id !== current) : ids);
  if (!locks.packaging) {
    const templateId = production.packaging.mode === 'none' ? null : pick('packaging', production.packaging.templateIds, packaging.template);
    packaging.enabled = templateId !== null;
    if (templateId) packaging.template = parsePackagingConfig({ enabled: true, template: templateId }).template;
    presentation.templateId = templateId;
  }
  if (!locks.cover) {
    // Undo and manual edits can change the actual cover independently of the original allocation metadata.
    const currentTitle = cover.title as Record<string, unknown> | undefined;
    const currentPreset = input.productionResources.covers.find(item => {
      const style = item.preset.stylesByPreset[production.outputPreset];
      return style && isDeepStrictEqual(style.framing, cover.framing)
        && isDeepStrictEqual({ primary: style.primary, secondary: style.secondary }, currentTitle?.styles);
    });
    const presetId = production.cover.mode === 'default' ? null : pick('cover', production.cover.presetIds, currentPreset?.id);
    const preset = presetId ? input.productionResources.covers.find(item => item.id === presetId) : null;
    const style = preset?.preset.stylesByPreset[production.outputPreset];
    if (presetId && !style) throw new BatchDomainError('conflict', '原制作设置的封面预设缺失或不支持当前画幅');
    const title = { ...(cover.title as Record<string, unknown> ?? {}) };
    if (style) {
      cover.framing = structuredClone(style.framing);
      title.styles = { primary: structuredClone(style.primary), secondary: structuredClone(style.secondary) };
    } else {
      delete cover.framing;
      delete title.styles;
    }
    if (Object.keys(title).length) cover.title = title;
    else delete cover.title;
    presentation.presetId = presetId;
    presentation.presetName = preset?.name ?? null;
  }
  if (before === JSON.stringify([packaging, cover])) return false;
  arrangement.packaging = packaging;
  arrangement.cover = cover;
  arrangement.presentationLocks = locks;
  arrangement.formulaPresentation = presentation;
  return true;
}

/** 旧成片也能在精调封面时取回本条脚本的标题。只读冻结记录，不改已保存的包装。 */
export function readScriptCoverTitle(db: Database.Database, planId: string) {
  const row = db.prepare(`SELECT json_extract(r.inputJson, '$.presentationProject.coverTitles') AS titles, o.scriptNumber
    FROM live_mixcut_formula_generation_outputs o JOIN live_mixcut_formula_generation_requests r ON r.id=o.requestId
    WHERE o.planId=?`).get(planId) as { titles: string | null; scriptNumber: string } | undefined;
  if (!row?.titles) return undefined;
  const title = JSON.parse(row.titles)?.[row.scriptNumber];
  if (typeof title?.primary !== 'string' || !title.primary.trim() || typeof title.secondary !== 'string') return undefined;
  return { primary: title.primary.trim(), secondary: title.secondary.trim() === title.primary.trim() ? '' : title.secondary.trim() };
}

/** Materialize once, after real audio placement. Reads only the frozen request and this output's timeline. */
export function initialFormulaPresentation(request: FormulaGenerationRequest, planId: string, timelineStageId: string,
  timeline: Extract<FormulaTimelineResult, { status: 'planned' }>) {
  const production = parseFormulaProductionSettings(request.input.settings.settings.production);
  const output = request.outputs.find(output => output.planId === planId);
  if (!output) throw new BatchDomainError('conflict', '包装成片不属于这次制作请求');
  const templateId = production.packaging.mode === 'none' ? null : choose(request, planId, 'packaging', production.packaging.templateIds);
  const presetId = production.cover.mode === 'default' ? null : choose(request, planId, 'cover', production.cover.presetIds);
  const preset = presetId ? request.input.productionResources.covers.find(item => item.id === presetId) : null;
  if (presetId && !preset) throw new BatchDomainError('conflict', '已冻结的封面预设缺失，请重新核对制作设置');
  const style = preset?.preset.stylesByPreset[production.outputPreset];
  if (preset && !style) throw new BatchDomainError('conflict', '已冻结的封面预设不支持当前画幅');
  const words = timeline.words.map(({ text, startUs, endUs }) => ({ text, startUs, endUs }));
  const project = request.input.presentationProject ?? {};
  // scriptKey 是工作表和行号（包含表头）；脚本序号才与确认时冻结的文案对应。
  const scriptNumber = output.scriptNumber;
  const scriptTitle = project.scriptTitles?.[scriptNumber];
  const templateCover = project.coverTitles?.[scriptNumber];
  const points = project.sellingPoints ?? [];
  const benefits = points.filter(point => !/标准|起草|国标|认可|质检|认证/u.test(point));
  const pickPoint = (pattern: RegExp) => benefits.find(point => pattern.test(point));
  const benefitSubtitle = /框架|实木|耐造|耐用|承重/u.test(scriptTitle ?? '')
    ? pickPoint(/框架|实木|承重/u)
    : pickPoint(/牛皮|皮/u);
  const secondaryCandidate = templateCover?.secondary && !/标准|起草|国标|认可|质检|认证/u.test(templateCover.secondary)
    ? templateCover.secondary : benefitSubtitle ?? project.packagingSubtitle;
  const coverPrimary = templateCover?.primary || scriptTitle || project.packagingTitle;
  const normalized = (value?: string) => value?.normalize('NFKC').replace(/[\p{P}\s]/gu, '').toLowerCase();
  const secondary = [secondaryCandidate, ...benefits].find(value => value && normalized(value) !== normalized(coverPrimary));
  const coverTitle = coverPrimary ? { primary: coverPrimary, secondary: secondary ?? '' } : undefined;
  // 封面上不放资质/标准类卖点；用户要的是产品利益点，不是「行业标准起草单位」。
  const coverPoints = benefits.length >= 3 ? benefits : points;
  const headings = new Set([normalized(coverTitle?.primary), normalized(coverTitle?.secondary)]);
  const packagingProject = { ...project, sellingPoints: coverPoints.filter(point => !headings.has(normalized(point))) };
  const vars = buildPackagingVars({ project: packagingProject, coverTitle, subtitleCues: words.map(word => ({ ...word, textSource: 'script' })) });
  for (const key of ['point1', 'point2', 'point3'] as const) {
    if (headings.has(normalized(vars[key]))) vars[key] = '';
  }
  const cues = buildLocalPointCues({ narrationText: words.map(word => word.text).join('，'), words, subtitleCues: words,
    sellingPoints: coverPoints, totalSec: (timeline.duration.bodyDurationUs + FINAL_EDIT_INTRO_DURATION_US) / 1e6,
    coverSec: FINAL_EDIT_INTRO_DURATION_US / 1e6, narrationPlaybackRate: 1 });
  const explicitCues = (timeline.onScreen ?? []).map(cue => ({
    id: `p_${createHash('sha256').update(JSON.stringify(['formula-text/1', timeline.mappingStageId, cue.blockId])).digest('hex').slice(0, 22)}`,
    text: cue.displayText, startSec: (cue.startUs + FINAL_EDIT_INTRO_DURATION_US) / 1e6,
    endSec: (cue.endUs + FINAL_EDIT_INTRO_DURATION_US) / 1e6,
  }));
  const cover = pickCoverAsset(request, planId, timeline);
  if (!cover && timeline.duration.clips.length > 0) throw new BatchDomainError('conflict', '没有可用于封面的已排片画面');
  return {
    presentationLocks: { packaging: false, cover: false },
    formulaPresentation: { version: 1, packagingMode: production.packaging.mode, templateId,
      coverMode: production.cover.mode, presetId, presetName: preset?.name ?? null },
    ...(cover ? { cover: { assetId: cover.assetId, timeUs: cover.timeUs,
      ...(style ? { framing: structuredClone(style.framing), title: { primary: vars.title, secondary: vars.subtitle,
        styles: { primary: structuredClone(style.primary), secondary: structuredClone(style.secondary) } } } : {}) } } : {}),
    packaging: parsePackagingConfig({ enabled: templateId !== null, template: templateId ?? undefined,
      varsOverrides: vars, pointCuesMode: explicitCues.length ? 'timed' : cues.mode, pointCuesEdited: false,
      pointCues: explicitCues.length ? explicitCues : cues.pointCues.map((cue, index) => ({ ...cue,
        id: `p_${createHash('sha256').update(JSON.stringify(['formula-cue/1', planId, timelineStageId, index, cue])).digest('hex').slice(0, 24)}` })),
    }),
  };
}
