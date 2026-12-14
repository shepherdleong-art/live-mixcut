/**
 * 配镜：AI 只负责给每行排出相关镜头，选哪个由这里的固定规矩决定。
 *
 * 纯函数：不读数据库、不调模型、不碰文件。输入是一批文案、素材清单、
 * AI 排序、卖点库、口播说明、手动换镜头和规矩参数；输出是每条成片的
 * 编号公式、每行的选择和标记，以及整批报告。
 *
 * 规矩（见 .scratch/爆文脚本配镜/spec.md 第 5、6 节）：
 * - 口播台词行放对应的口播镜头；口播名额按「平台 × 素材编号」独立计数：
 *   同一平台内一个素材编号只能用 1 次，跨平台时同编号可各用 1 次；
 * - 口播名额用完、或本平台根本没有这句台词的口播镜头时，不再少出，
 *   改为普通配音行继续走非口播选镜，并推一条黄标说明降级原因；
 *   只有降级后连本平台可用非口播镜头都排不出来，才按既有非口播缺镜少出；
 * - 其他行先在前 K 个够贴的镜头里挑本批用得最少、不违反查重的；
 *   都违反就往后找（超出前 K 个）→ 用不够贴的 → 最后放宽查重；
 * - 查重只看候选会不会让共用数新超上限；同一文案的份最多共用一半；
 * - 非口播开场镜头全批不重复，口播开场镜头只在同一平台内校验重复；
 *   一条成片里同一个镜头不出现两次；
 * - 首镜在够贴且满足硬条件的候选里优先开头用途，最后一行优先结尾用途；
 *   全景展示、全景体验仍是结尾适配事实，但不能越过结尾用途偏好；
 * - 用途只是软偏好，没有匹配时沿用原 chain、放宽和兜底；
 * - 按勾选顺序先处理具体份次，再按份次轮转处理其余脚本，
 *   未勾选旧稿绝不会抢走勾选脚本的口播名额；输出再按原文案序号与份次稳定排序，
 *   保证脚本表序号映射不受勾选顺序影响；
 * - 排不满规矩的份少出并写明原因。
 */
import {
  estimateSeconds, naturalCompare, platformVoiceLines, round1, usableSecondsOf, voiceLineText,
} from './common.ts';
import { pairOverlap, VIRAL_OVERLAP_WARN_PCT } from './overlap.ts';
import { type FormulaMaterialFolder } from '../formula/material-folders.ts';
import { showsVisualDetail, visualDetailOf } from '../visual-detail.ts';
import { filenameShotScale, isWideMaterial } from '../formula/parse.ts';
import { PREFERRED_MIN_SHOT_US } from '../scheduling/types.ts';
import {
  formulaPlacementTier, hasFormulaPlacement, type FormulaMaterialPlacement,
} from '../formula/material-placement.ts';
import { checkViralCopyLine } from './copy-check.ts';
import { normalizeVoiceOverLine, voiceQuotaKey } from './voice-quota.ts';
import {
  VIRAL_DEFAULT_CAP,
  VIRAL_DEFAULT_MIN_FIT_PCT,
  VIRAL_DEFAULT_TOP_K,
  VIRAL_FILLER_TOLERANCE_SEC,
  VIRAL_TAIL_SEC,
} from './planner-types.ts';
import type {
  ViralCandidate,
  ViralCopyLine,
  ViralMaterialItem,
  ViralOverlapPair,
  ViralPickReason,
  ViralPlannedFilm,
  ViralPlannedSlot,
  ViralPlannerFlag,
  ViralPlannerInput,
  ViralPlannerReport,
  ViralPlannerResult,
  ViralPlannerSkip,
  ViralScriptDraft,
  ViralPlatform,
  ViralScriptRanking,
  ViralSharedDistributionBucket,
  ViralShotOverride,
  ViralShotUsage,
} from './planner-types.ts';

export const VIRAL_PLANNER_VERSION = 'viral-planner/4' as const;

/** 去重后的一组素材（同一编号可能有几份文件）。 */
interface ShotGroup {
  code: string;
  items: ViralMaterialItem[];
  isVo: boolean;
  wide: boolean;
  wideExperience: boolean;
  /** 同一编号多份文件的用途并集；只用于位置偏好，不增加候选或权重。 */
  folders: FormulaMaterialFolder[];
}

interface ResolvedOptions {
  cap: number;
  topK: number;
  minFitPct: number;
}

/** 已经排完的成片，用于查重。 */
interface DoneFilm {
  scriptId: string;
  nonVo: Set<string>;
}

/** 一行的一个候选；rank 是这一行可用候选里的名次，从 1 数。 */
interface RankedShot {
  group: ShotGroup;
  score: number;
  rank: number;
}

/** 一次选择的结果。placement 表示这次越级是为位置用途，而不是查重。 */
interface ChainPick {
  shot: RankedShot;
  how: 'top' | 'beyond' | 'weak' | 'relaxed';
  placement?: boolean;
}

interface SlotDraft {
  index: number;
  text: string;
  paragraph: string;
  sellingPointIds: readonly string[];
  kind: 'vo' | 'shot';
  group: ShotGroup;
  material: ViralMaterialItem;
  score: number | null;
  rank: number | null;
  pick: ViralPickReason;
  estimatedSeconds: number;
  usableSeconds: number | null;
  candidates: ViralCandidate[];
  flags: ViralPlannerFlag[];
}

interface FilmPlan {
  film: ViralPlannedFilm;
  nonVo: Set<string>;
}

interface SkipPlan {
  lineIndex: number | null;
  reason: string;
}

/**
 * 只有真的能提供引用文本的口播素材才按口播镜头排；
 * 口播判断为真、但确认没有可用原声的素材仍可作为画面使用。
 */
const isVoiceOverItem = (item: ViralMaterialItem): boolean =>
  item.voiceOver && voiceLineText(item) !== null;

const itemPlatformOk = (item: ViralMaterialItem, platform: ViralPlatform): boolean =>
  item.platforms.length === 0 || item.platforms.includes(platform);

const groupPlatformOk = (group: ShotGroup, platform: ViralPlatform): boolean =>
  group.items.some(item => itemPlatformOk(item, platform));

/**
 * 素材清单按编号归组；同一编号的多份文件只算一个镜头。
 * 统一清单已经按素材身份去重；这里再防一层，旧快照里同素材多个别名也不会重复计权。
 */
function buildGroups(materials: readonly ViralMaterialItem[]): Map<string, ShotGroup> {
  const groups = new Map<string, ShotGroup>();
  const seenAssets = new Set<string>();
  for (const item of materials) {
    const code = String(item.logicalCode ?? '').trim();
    if (!code || seenAssets.has(item.assetId)) continue;
    seenAssets.add(item.assetId);
    let group = groups.get(code);
    if (!group) {
      group = { code, items: [], isVo: false, wide: false, wideExperience: false, folders: [] };
      groups.set(code, group);
    }
    group.items.push(item);
    if (isVoiceOverItem(item)) group.isVo = true;
    if (item.wide) group.wide = true;
    if (item.wideExperience) group.wideExperience = true;
    for (const folder of item.folders ?? []) {
      if (!group.folders.includes(folder)) group.folders.push(folder);
    }
  }
  for (const group of groups.values()) {
    group.items.sort((left, right) => naturalCompare(left.assetId, right.assetId));
  }
  return groups;
}

/** 平台能用的代表素材：先挑没缺分析信息的，再按 assetId 排序。 */
function representativeOf(group: ShotGroup, platform: ViralPlatform): ViralMaterialItem {
  const eligible = group.items.filter(item => itemPlatformOk(item, platform));
  const pool = eligible.length ? eligible : group.items;
  const sorted = [...pool].sort(
    (left, right) => left.missing.length - right.missing.length || naturalCompare(left.assetId, right.assetId),
  );
  return sorted[0]!;
}

function resolveOptions(input: ViralPlannerInput['options']): ResolvedOptions {
  const cap = Number.isFinite(input?.cap) ? Math.max(0, Math.floor(input!.cap!)) : VIRAL_DEFAULT_CAP;
  const topKRaw = Number.isFinite(input?.topK) ? Math.floor(input!.topK!) : VIRAL_DEFAULT_TOP_K;
  const topK = Math.max(1, topKRaw);
  const minFitPct = Number.isFinite(input?.minFitPct)
    ? Math.min(100, Math.max(0, input!.minFitPct!))
    : VIRAL_DEFAULT_MIN_FIT_PCT;
  return { cap, topK, minFitPct };
}

/** 从 AI 排序里整理出每一行的候选：同编号取最高分，按分数和编号排序。 */
function buildRankings(
  rankings: readonly ViralScriptRanking[],
  groups: Map<string, ShotGroup>,
): Map<string, RankedShot[]> {
  const scoresByLine = new Map<string, Map<string, number>>();
  for (const ranking of rankings) {
    for (const line of ranking.lines) {
      const key = `${ranking.scriptId}#${line.lineIndex}`;
      let scores = scoresByLine.get(key);
      if (!scores) {
        scores = new Map<string, number>();
        scoresByLine.set(key, scores);
      }
      for (const candidate of line.candidates) {
        const group = groups.get(candidate.code);
        if (!group || group.isVo) continue;
        const score = Number.isFinite(candidate.score) ? Math.min(10, Math.max(0, candidate.score)) : 0;
        scores.set(group.code, Math.max(scores.get(group.code) ?? 0, score));
      }
    }
  }
  const result = new Map<string, RankedShot[]>();
  for (const [key, scores] of scoresByLine) {
    const list = Array.from(scores.entries())
      .map(([code, score]) => ({ group: groups.get(code)!, score, rank: 0 }))
      .filter(item => item.score > 0)
      .sort((left, right) => right.score - left.score || naturalCompare(left.group.code, right.group.code));
    list.forEach((item, index) => {
      item.rank = index + 1;
    });
    result.set(key, list);
  }
  return result;
}

/** 口播原句和统一原声引用（或旧快照台词）按去标点的文本比。 */
function voiceFilesFor(group: ShotGroup, phrase: string): ViralMaterialItem[] {
  const target = normalizeVoiceOverLine(phrase);
  return group.items.filter(item => item.voiceOver && target
    && normalizeVoiceOverLine(voiceLineText(item) ?? '') === target);
}

export function planViralBatch(input: ViralPlannerInput): ViralPlannerResult {
  const options = resolveOptions(input.options);
  const groups = buildGroups(input.materials);
  const groupList = Array.from(groups.values()).sort((left, right) => naturalCompare(left.code, right.code));
  const rankedByLine = buildRankings(input.rankings, groups);
  const overridesByKey = new Map<string, ViralShotOverride>();
  for (const override of input.overrides ?? []) {
    overridesByKey.set(`${override.scriptId}#${override.copy}#${override.lineIndex}`, override);
  }
  const fixedPicksByKey = new Map<string, ViralShotOverride>();
  for (const fixed of input.fixedPicks ?? []) {
    fixedPicksByKey.set(`${fixed.scriptId}#${fixed.copy}#${fixed.lineIndex}`, fixed);
  }

  const declaredVoLines = input.voLines ?? [];
  const voNoteByLine = new Map<string, string>();
  for (const note of input.voNotes ?? []) {
    const key = normalizeVoiceOverLine(note.line);
    if (key && note.text.trim()) voNoteByLine.set(key, note.text.trim());
  }

  /** 这一行是不是逐字写着某句口播台词；是的话返回台词原句。 */
  const resolveVoiceOverLine = (line: ViralCopyLine, voPhrases: readonly string[]): string | null => {
    const normalizedLine = normalizeVoiceOverLine(line.text);
    if (!normalizedLine) return null;
    const explicit = line.voIndex !== null && line.voIndex !== undefined ? declaredVoLines[line.voIndex] : undefined;
    if (line.isVoiceOver) {
      const contained = voPhrases
        .filter(phrase => normalizedLine.includes(normalizeVoiceOverLine(phrase)))
        .sort((left, right) => normalizeVoiceOverLine(right).length - normalizeVoiceOverLine(left).length)[0];
      return contained ?? explicit ?? line.text;
    }
    // 没标口播但整行和某句台词逐字一样，也按口播处理（文案是逐字写着的）。
    return voPhrases.find(phrase => normalizeVoiceOverLine(phrase) === normalizedLine) ?? null;
  };
  const noteForLine = (phrase: string | null): string | null =>
    phrase ? voNoteByLine.get(normalizeVoiceOverLine(phrase)) ?? null : null;

  const usage = new Map<string, number>();
  /** 口播名额占用：键是「平台#素材编号」，只在同一平台内扣减，跨平台各自独立。 */
  const voUsage = new Map<string, number>();
  /** 非口播开场镜头全批不重复；口播开场只在同一平台内校验重复。 */
  const openings = new Set<string>();
  const voOpenings = new Map<ViralPlatform, Set<string>>();
  const done: DoneFilm[] = [];
  const films: ViralPlannedFilm[] = [];
  const skippedEntries: Array<{ scriptIndex: number; copy: number; skip: ViralPlannerSkip }> = [];

  const usageOf = (code: string): number => usage.get(code) ?? 0;
  const markUsed = (code: string): void => {
    usage.set(code, usageOf(code) + 1);
  };
  const voUsageOf = (platform: ViralPlatform, code: string): number => voUsage.get(voiceQuotaKey(platform, code)) ?? 0;
  const markVoUsed = (platform: ViralPlatform, code: string): void => {
    const key = voiceQuotaKey(platform, code);
    voUsage.set(key, (voUsage.get(key) ?? 0) + 1);
  };
  const voOpeningsOf = (platform: ViralPlatform): Set<string> => {
    let set = voOpenings.get(platform);
    if (!set) {
      set = new Set<string>();
      voOpenings.set(platform, set);
    }
    return set;
  };

  const copyFlagsFor = (line: ViralCopyLine, voNote: string | null): ViralPlannerFlag[] => {
    const readout = checkViralCopyLine({
      text: line.text,
      sellingPointIds: line.sellingPointIds,
      sellingPoints: input.sellingPoints,
      voNote,
    });
    return Array.from(readout.flags);
  };

  const scriptCount = input.scripts.length;
  const maxCopies = Math.max(0, ...input.scripts.map(item => Math.max(0, Math.floor(item.copies))));

  const priority = new Map(input.priorityFilmIds?.map((id, index) => [id, index]));
  const processOrder: Array<{ scriptIndex: number; copy: number; priority: number }> = [];
  for (let index = 0; index < maxCopies; index += 1) {
    input.scripts.forEach((script, scriptIndex) => {
      if (index >= Math.floor(script.copies)) return;
      const copy = script.copyNumbers?.[index] ?? index + 1;
      processOrder.push({
        scriptIndex, copy, priority: priority.get(`${script.id}-${copy}`) ?? priority.size,
      });
    });
  }
  // 稳定排序保留未勾选份次原有的轮转顺序。
  processOrder.sort((left, right) => left.priority - right.priority);

  for (const { scriptIndex, copy } of processOrder) {
    const scriptItem = input.scripts[scriptIndex]!;
    const plannedFilm = planOneFilm(scriptItem, scriptIndex, copy);
    if (plannedFilm && 'film' in plannedFilm) {
      films.push(plannedFilm.film);
      done.push({ scriptId: plannedFilm.film.scriptId, nonVo: plannedFilm.nonVo });
      const opening = plannedFilm.film.slots[0]!;
      for (const slot of plannedFilm.film.slots) {
        markUsed(slot.code);
        if (slot.kind === 'vo') markVoUsed(plannedFilm.film.platform, slot.code);
      }
      if (opening.kind === 'vo') voOpeningsOf(plannedFilm.film.platform).add(opening.code);
      else openings.add(opening.code);
    } else if (plannedFilm) {
      skippedEntries.push({ scriptIndex, copy, skip: { scriptId: scriptItem.id, copy, ...plannedFilm } });
    }
  }

  // 输出顺序只看原文案序号和份次，和勾选优先级无关。
  films.sort((left, right) => left.scriptIndex - right.scriptIndex || left.copy - right.copy);
  skippedEntries.sort((left, right) => left.scriptIndex - right.scriptIndex || left.copy - right.copy);

  return {
    options,
    films,
    skipped: skippedEntries.map(entry => entry.skip),
    report: buildReport(films, options, usage, groupList.filter(group => !group.isVo), scriptCount),
  };

  /** 排一条成片；排不满就返回少出的原因，调用方不会提交它用过的镜头。 */
  function planOneFilm(scriptItem: ViralScriptDraft, scriptIndex: number, copy: number): FilmPlan | SkipPlan | null {
    const lines = scriptItem.lines;
    if (!lines.length) return null;
    const platformPhrases = platformVoiceLines(input.materials, scriptItem.platform);
    // 有景别栏的拍摄清单，自动首尾只用全景或匹配台词的口播。同号多文件必须都符合，
    // 因为确认后的公式按编号轮换文件。旧素材库没有景别栏时保留原有用途偏好。
    const platformItems = input.materials.filter(item => itemPlatformOk(item, scriptItem.platform));
    const hasShotScale = platformItems.some(item => filenameShotScale(item.fileName) !== null);
    const wideCodes = new Set(groupList.filter(group => {
      const files = group.items.filter(item => itemPlatformOk(item, scriptItem.platform));
      return files.length > 0 && files.every(item => isWideMaterial(item.fileName, item.wide, item.wideExperience));
    }).map(group => group.code));
    const shortCodes = new Set(platformItems.filter(item => item.usableInUs !== null && item.usableOutUs !== null
      && item.usableOutUs - item.usableInUs < PREFERRED_MIN_SHOT_US).map(item => item.logicalCode));
    const lineVoPhrases = lines.map(line => resolveVoiceOverLine(line, platformPhrases));
    // 先确定实际能用的口播镜头，降级的行也计入本片非口播共用上限。
    const reservedVo = new Set<string>();
    const voicePicks = lineVoPhrases.map((phrase, index) => {
      if (!phrase) return null;
      const key = `${scriptItem.id}#${copy}#${lines[index]!.index}`;
      const override = overridesByKey.get(key);
      const fixed = fixedPicksByKey.get(key);
      const versions = groupList.filter(group => group.isVo
        && voiceFilesFor(group, phrase).some(item => itemPlatformOk(item, scriptItem.platform)));
      const specified = (pick: ViralShotOverride | undefined) => {
        const group = pick && groups.get(pick.code);
        return group && group.isVo && voiceFilesFor(group, phrase).length ? group : undefined;
      };
      const manualGroup = specified(override);
      const fixedGroup = specified(fixed);
      const group = manualGroup ?? fixedGroup ?? versions.find(candidate =>
        !reservedVo.has(candidate.code) && !voUsageOf(scriptItem.platform, candidate.code));
      if (group) reservedVo.add(group.code);
      return { group, versions, manualGroup, fixedGroup };
    });
    const nonVoCount = voicePicks.filter(pick => !pick?.group).length;
    // 同一文案的几份最多共用一半非口播镜头；1 行的文案就是 0，两份不能共用。
    const sameLimit = Math.floor(nonVoCount / 2);
    const draftCodes = new Set<string>();
    const draftNonVo = new Set<string>();
    const slots: SlotDraft[] = [];
    let skip: SkipPlan | null = null;

    /** 这个镜头加进来会不会让和别的成片的共用数「新超」上限。 */
    const overlapOk = (code: string): boolean =>
      done.every(film => {
        if (!film.nonVo.has(code)) return true;
        let shared = 0;
        for (const selected of draftNonVo) if (film.nonVo.has(selected)) shared += 1;
        const limit = film.scriptId === scriptItem.id ? sameLimit : options.cap;
        return shared + 1 <= limit;
      });

    /**
     * 一条成片里同一个镜头不出现两次；开场还不能和本批已用过的非口播开场重复。
     * 口播开场按「平台 × 素材编号」在口播选镜里校验，不进这个集合。
     */
    const hardOk = (code: string, isFirstLine: boolean): boolean =>
      !draftCodes.has(code) && (!isFirstLine || !openings.has(code));

    const leastUsedSort = (list: RankedShot[]): RankedShot[] =>
      [...list].sort(
        (left, right) =>
          usageOf(left.group.code) - usageOf(right.group.code) ||
          right.score - left.score ||
          naturalCompare(left.group.code, right.group.code),
      );

    /** 依次试：前 K 个够贴 → 超出前 K 个 → 不够贴 → 放宽查重。 */
    const runChain = (pool: RankedShot[], hard: (code: string) => boolean): ChainPick | null => {
      if (!pool.length) return null;
      const floor = pool[0]!.score * (options.minFitPct / 100);
      const good = pool.filter(item => item.score >= floor);
      const weak = pool.filter(item => item.score < floor);
      const allowed = (item: RankedShot): boolean => hard(item.group.code) && overlapOk(item.group.code);
      const pickFrom = (list: RankedShot[]): RankedShot | null => leastUsedSort(list.filter(allowed))[0] ?? null;
      const top = pickFrom(good.slice(0, options.topK));
      if (top) return { shot: top, how: 'top' };
      const beyond = pickFrom(good.slice(options.topK));
      if (beyond) return { shot: beyond, how: 'beyond' };
      const weakPick = pickFrom(weak);
      if (weakPick) return { shot: weakPick, how: 'weak' };
      // 放宽查重：不再看共用数，但仍然遵守开场不重复、同片不重复和平台标注。
      const relaxed = leastUsedSort((good.length ? good : weak).filter(item => hard(item.group.code)))[0] ?? null;
      if (relaxed) return { shot: relaxed, how: 'relaxed' };
      return null;
    };

    /**
     * 位置偏好：只在够贴、平台可用且满足同片不重复、开场不重复和查重的候选里优先。
     * 不单独放宽查重；匹配不上就交回原有 chain、放宽和兜底。
     */
    const placementFittingPick = (pool: RankedShot[], placement: FormulaMaterialPlacement,
      isFirstLine: boolean): ChainPick | null => {
      const floor = pool[0]!.score * (options.minFitPct / 100);
      const matches = pool.filter(item =>
        formulaPlacementTier(item.group, placement) === 0 && item.score >= floor);
      if (!matches.length) return null;
      const allowed = (item: RankedShot): boolean => hardOk(item.group.code, isFirstLine) && overlapOk(item.group.code);
      const pick = leastUsedSort(matches.filter(allowed))[0] ?? null;
      return pick ? { shot: pick, how: pick.rank > options.topK ? 'beyond' : 'top', placement: true } : null;
    };

    /** 最后一行优先结尾用途，其次才沿用全景展示/全景体验；都只在够贴的候选里优先。 */
    const selectShot = (pool: RankedShot[], isFirstLine: boolean, isLastLine: boolean): ChainPick | null => {
      if (isFirstLine) {
        const opening = placementFittingPick(pool, 'opening', isFirstLine);
        if (opening) return opening;
      }
      if (isLastLine) {
        const ending = placementFittingPick(pool, 'ending', isFirstLine);
        if (ending) return ending;
        const floor = pool[0]!.score * (options.minFitPct / 100);
        const wideFitting = pool.filter(
          item => formulaPlacementTier(item.group, 'ending') >= 1
            && formulaPlacementTier(item.group, 'ending') <= 2 && item.score >= floor,
        );
        if (wideFitting.length) {
          const allowed = (item: RankedShot): boolean => hardOk(item.group.code, isFirstLine) && overlapOk(item.group.code);
          const widePick = leastUsedSort(wideFitting.filter(allowed))[0] ?? null;
          if (widePick) return { shot: widePick, how: widePick.rank > options.topK ? 'beyond' : 'top', placement: true };
          const relaxedWide = leastUsedSort(wideFitting.filter(item => hardOk(item.group.code, isFirstLine)))[0] ?? null;
          if (relaxedWide) return { shot: relaxedWide, how: 'relaxed', placement: true };
        }
      }
      return runChain(pool, code => hardOk(code, isFirstLine));
    };

    /** 没有相关候选（或候选都排不进）时，按同一位置语义优先，但不强配。 */
    const chooseFallback = (isFirstLine: boolean, isLastLine: boolean): ShotGroup | null => {
      let pool = groupList.filter(
        group => !group.isVo && groupPlatformOk(group, scriptItem.platform) && !draftCodes.has(group.code),
      );
      if (hasShotScale && (isFirstLine || isLastLine)) pool = pool.filter(group => wideCodes.has(group.code));
      if (isFirstLine) {
        pool = pool.filter(group => !openings.has(group.code));
      }
      const withinLimit = pool.filter(group => overlapOk(group.code));
      if (withinLimit.length) pool = withinLimit;
      const sustained = pool.filter(group => !shortCodes.has(group.code));
      if (sustained.length) pool = sustained;
      if (isFirstLine) {
        const opening = pool.filter(group => hasFormulaPlacement(group.folders, 'opening'));
        if (opening.length) pool = opening;
      }
      if (isLastLine) {
        const ending = pool.filter(group => hasFormulaPlacement(group.folders, 'ending'));
        if (ending.length) {
          pool = ending;
        } else {
          const wide = pool.filter(group => group.wide || group.wideExperience);
          if (wide.length) pool = wide;
        }
      }
      pool.sort((left, right) => usageOf(left.code) - usageOf(right.code) || naturalCompare(left.code, right.code));
      return pool[0] ?? null;
    };

    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]!;
      const isFirstLine = index === 0;
      const isLastLine = index === lines.length - 1;
      const voPhrase = lineVoPhrases[index]!;
      const override = overridesByKey.get(`${scriptItem.id}#${copy}#${line.index}`);
      const fixedPick = fixedPicksByKey.get(`${scriptItem.id}#${copy}#${line.index}`);
      const placementFlags: ViralPlannerFlag[] = [];
      const copyFlags = copyFlagsFor(line, noteForLine(voPhrase));

      if (voPhrase) {
        const { group, versions, manualGroup, fixedGroup } = voicePicks[index]!;
        if (override && !manualGroup && (group || groups.get(override.code)?.isVo)) {
          placementFlags.push({ level: 'red', kind: 'rule', text: '手动指定的镜头对不上这句口播台词，改用自动选择' });
        }
        if (!group) {
          placementFlags.push({
            level: 'yellow', kind: 'rule',
            text: versions.length
              ? `第 ${index + 1} 行口播台词「${voPhrase}」：这个平台的口播名额已用完，已改为普通配音与非口播镜头`
              : `第 ${index + 1} 行口播台词「${voPhrase}」：这个平台没有能用的口播镜头，已改为普通配音与非口播镜头`,
          });
        } else {
          const files = voiceFilesFor(group, voPhrase);
          if (manualGroup || fixedGroup) {
            const label = manualGroup ? '手动指定的' : '固定的';
            if (manualGroup) placementFlags.push({ level: 'gray', kind: 'manual', text: '手动指定' });
            if (draftCodes.has(group.code)) {
              placementFlags.push({ level: 'red', kind: 'rule', text: `${label}口播镜头在这条成片里已经用过` });
            }
            if (voUsageOf(scriptItem.platform, group.code)) {
              placementFlags.push({ level: 'red', kind: 'dup', text: `${label}口播镜头已经被这个平台的别的成片用过` });
            }
            if (!versions.includes(group)) {
              placementFlags.push({ level: 'red', kind: 'platform',
                text: `${label}口播镜头只标了「${[...new Set(files.flatMap(item => item.platforms))].join('、')}」，不能用在${scriptItem.platform}` });
            }
            if (isFirstLine && voOpeningsOf(scriptItem.platform).has(group.code)) {
              placementFlags.push({ level: 'red', kind: 'dup', text: `${label}开场镜头和这个平台的别的成片重复` });
            }
          }
          const material = representativeOf({ ...group, items: files }, scriptItem.platform);
          const candidates: ViralCandidate[] = versions
            .slice(0, 10)
            .map((candidate, candidateIndex) => ({
              code: candidate.code,
              score: 0,
              rank: candidateIndex + 1,
              group: candidate.items[0]?.group ?? '',
              wide: candidate.wide,
              wideExperience: candidate.wideExperience,
            }));
          slots.push({
            index,
            text: line.text,
            paragraph: line.paragraph,
            sellingPointIds: line.sellingPointIds,
            kind: 'vo',
            group,
            material,
            score: null,
            rank: null,
            pick: manualGroup ? 'manual' : fixedGroup ? 'fixed' : 'vo',
            estimatedSeconds: estimateSeconds(voPhrase),
            usableSeconds: usableSecondsOf(material),
            candidates,
            flags: [...copyFlags, ...placementFlags],
          });
          draftCodes.add(group.code);
          continue;
        }
      }

      // 非口播行：先看 AI 排序里平台能用的候选。
      const ranked = rankedByLine.get(`${scriptItem.id}#${line.index}`) ?? [];
      const detail = visualDetailOf(line.text);
      // 旧审稿快照可能没有时间字段，是否缺分析以素材清单为准，生成前再核验整帧边界。
      // 同编号可能轮换到多份文件，必须逐份有画面依据。用户明确指定的镜头仍按原选择。
      const matchesDetail = (group: ShotGroup) => !detail || group.items
        .filter(item => itemPlatformOk(item, scriptItem.platform))
        .every(item => !item.missing.length && showsVisualDetail(detail,
          [item.description, ...item.actions, item.fileName].join(' ')));
      const wideRequired = !detail && hasShotScale && (isFirstLine || isLastLine);
      const relevant = ranked.filter(item => groupPlatformOk(item.group, scriptItem.platform)
        && (!wideRequired || wideCodes.has(item.group.code)) && matchesDetail(item.group));
      // 勾选后生成时，使用次数和位置只能在与最佳匹配接近的镜头之间取舍。
      const eligibleRanked = priority.has(`${scriptItem.id}-${copy}`) && relevant.length
        ? relevant.filter(item => item.score >= Math.max(6, relevant[0].score - 1))
        : relevant;
      const blockedRanked = ranked.filter(item => !groupPlatformOk(item.group, scriptItem.platform));

      // 这一行讲的题材拍了、但都只标了别的平台：标黄写明。
      if (blockedRanked.length && !ranked.some(item => groupPlatformOk(item.group, scriptItem.platform))) {
        const platforms = Array.from(
          new Set(blockedRanked.flatMap(item => item.group.items.flatMap(source => source.platforms))),
        );
        placementFlags.push({
          level: 'yellow',
          kind: 'platform',
          text: `这一行讲的内容有镜头，但只标了别的平台（${platforms.join('、')}），${scriptItem.platform}用不了`,
        });
      }

      let chosen: RankedShot | null = null;
      let pickReason: ViralPickReason = 'top';
      let chosenMaterial: ViralMaterialItem | null = null;

      if (override) {
        const overridden = groups.get(override.code);
        if (overridden && !overridden.isVo) {
          const scoreOfOverride = eligibleRanked.find(item => item.group.code === overridden.code);
          const anyRank = ranked.find(item => item.group.code === overridden.code);
          chosen = { group: overridden, score: scoreOfOverride?.score ?? anyRank?.score ?? 0, rank: scoreOfOverride?.rank ?? 0 };
          pickReason = 'manual';
          chosenMaterial = representativeOf(overridden, scriptItem.platform);
          placementFlags.push({ level: 'gray', kind: 'manual', text: '手动指定' });
          if (!groupPlatformOk(overridden, scriptItem.platform)) {
            placementFlags.push({
              level: 'red',
              kind: 'platform',
              text: `手动指定的镜头只标了「${Array.from(new Set(overridden.items.flatMap(item => item.platforms))).join('、')}」，违反平台标注，不能用在${scriptItem.platform}`,
            });
          }
          if (!overlapOk(overridden.code)) {
            placementFlags.push({ level: 'red', kind: 'dup', text: '手动指定的镜头让这条成片和别的成片共用超过上限' });
          }
          if (isFirstLine && openings.has(overridden.code)) {
            placementFlags.push({ level: 'red', kind: 'dup', text: '手动指定的开场镜头和别的成片重复' });
          }
          if (draftCodes.has(overridden.code)) {
            placementFlags.push({ level: 'red', kind: 'rule', text: '手动指定的镜头在这条成片里已经用过' });
          }
        } else {
          placementFlags.push({ level: 'red', kind: 'rule', text: '手动指定的镜头不能用，改用自动选择' });
        }
      }

      if (!chosen && fixedPick) {
        // 固定位置：照用原镜头，不加「手动指定」灰标；真违反规矩时照常标红。
        const fixedGroup = groups.get(fixedPick.code);
        if (fixedGroup && !fixedGroup.isVo) {
          const fixedRanked = eligibleRanked.find(item => item.group.code === fixedGroup.code);
          const fixedScore = fixedRanked?.score ?? ranked.find(item => item.group.code === fixedGroup.code)?.score ?? 0;
          chosen = { group: fixedGroup, score: fixedScore, rank: fixedRanked?.rank ?? 0 };
          pickReason = 'fixed';
          chosenMaterial = representativeOf(fixedGroup, scriptItem.platform);
          if (!groupPlatformOk(fixedGroup, scriptItem.platform)) {
            placementFlags.push({
              level: 'red',
              kind: 'platform',
              text: `固定的镜头只标了「${Array.from(new Set(fixedGroup.items.flatMap(item => item.platforms))).join('、')}」，违反平台标注，不能用在${scriptItem.platform}`,
            });
          }
          if (!overlapOk(fixedGroup.code)) {
            placementFlags.push({ level: 'red', kind: 'dup', text: '固定的镜头让这条成片和别的成片共用超过上限' });
          }
          if (isFirstLine && openings.has(fixedGroup.code)) {
            placementFlags.push({ level: 'red', kind: 'dup', text: '固定的开场镜头和别的成片重复' });
          }
          if (draftCodes.has(fixedGroup.code)) {
            placementFlags.push({ level: 'red', kind: 'rule', text: '固定的镜头在这条成片里已经用过' });
          }
        }
      }

      if (!chosen) {
        if (eligibleRanked.length) {
          // 勾选稿已经过贴合分门槛。在可用且未超出重合上限的候选中，先换原片，再比时长。
          const fresh = priority.has(`${scriptItem.id}-${copy}`)
            ? eligibleRanked.filter(({ group }) => !usageOf(group.code)
              && hardOk(group.code, isFirstLine) && overlapOk(group.code)) : [];
          const choices = fresh.length ? fresh : eligibleRanked;
          const floor = choices[0].score * options.minFitPct / 100;
          const sustained = choices.filter(item => !shortCodes.has(item.group.code));
          const canUseLonger = sustained.some(item => item.score >= floor && hardOk(item.group.code, isFirstLine));
          const pool = canUseLonger ? sustained : choices;
          const picked = detail ? runChain(pool, code => hardOk(code, isFirstLine))
            : selectShot(pool, isFirstLine, isLastLine);
          if (picked) {
            chosen = picked.shot;
            pickReason = picked.how;
            if (picked.how === 'beyond') {
              placementFlags.push({
                level: 'yellow',
                kind: 'fit',
                text: picked.placement
                  ? `为了位置适配，超出前 ${options.topK} 个，改用第 ${picked.shot.rank} 名`
                  : `前 ${options.topK} 个够贴的镜头都会违反查重，超出前 ${options.topK} 个，改用第 ${picked.shot.rank} 名`,
              });
            } else if (picked.how === 'weak') {
              placementFlags.push({
                level: 'yellow',
                kind: 'fit',
                text: `够贴的镜头都会违反查重，只能用不够贴的（不到第一名的 ${options.minFitPct}%）`,
              });
            } else if (picked.how === 'relaxed') {
              placementFlags.push({ level: 'red', kind: 'dup', text: '找不到不违反查重的贴合镜头，放宽查重' });
            }
          }
        }
        if (!chosen && detail) {
          // 模型漏排时只从看得清该细节的文件补选，不退回同产品的普通展示。
          const pool = groupList.filter(group => !group.isVo && groupPlatformOk(group, scriptItem.platform)
            && hardOk(group.code, isFirstLine) && matchesDetail(group));
          const fallback = pool.sort((a, b) => Number(overlapOk(b.code)) - Number(overlapOk(a.code))
            || usageOf(a.code) - usageOf(b.code)
            || Number(shortCodes.has(a.code)) - Number(shortCodes.has(b.code)) || naturalCompare(a.code, b.code))[0];
          if (!fallback) {
            skip = { lineIndex: index, reason: `第${index + 1}行「${line.text}」缺少可用的${detail.label}近景，请补充素材或调整该句` };
            break;
          }
          chosen = { group: fallback, score: 0, rank: 0 };
          pickReason = 'fallback';
          placementFlags.push({ level: 'yellow', kind: 'fit', text: `按画面分析补选${detail.label}近景，请核对` });
          if (!overlapOk(fallback.code)) placementFlags.push({ level: 'red', kind: 'dup', text: '细节镜头已超过共用上限' });
        }
        if (!chosen) {
          // 候选都排不进，或者 AI 根本没排出这个平台能用的镜头：用别的镜头顶上并标黄。
          placementFlags.push({
            level: 'yellow',
            kind: 'fit',
            text: eligibleRanked.length
              ? '相关镜头都不满足规矩，改用别的可用镜头顶上'
              : 'AI 没排出这个平台能用的相关镜头，用本批用得最少的镜头顶上',
          });
          const fallback = chooseFallback(isFirstLine, isLastLine);
          if (!fallback) {
            skip = {
              lineIndex: index,
              reason: wideRequired ? `第 ${index + 1} 行缺少本平台可用且未占用的全景，也没有匹配台词的口播镜头` : isFirstLine
                ? `第 ${index + 1} 行是开场，这个平台能用的开场镜头都用过了，没法保证开场镜头全批不重复`
                : `第 ${index + 1} 行没有能用的镜头（相关候选都在同一条成片里用过，别的镜头也不够）`,
            };
            break;
          }
          chosen = { group: fallback, score: 0, rank: 0 };
          pickReason = 'fallback';
          if (!overlapOk(fallback.code)) placementFlags.push({ level: 'red', kind: 'dup', text: '可用镜头都超过共用上限，放宽查重' });
        }
      }

      const material = chosenMaterial ?? representativeOf(chosen.group, scriptItem.platform);
      const usableSeconds = usableSecondsOf(material);
      const estimatedSeconds = estimateSeconds(line.text);
      const flags = [...copyFlags, ...placementFlags];
      if (usableSeconds !== null && estimatedSeconds > usableSeconds + VIRAL_FILLER_TOLERANCE_SEC) {
        flags.push({
          level: 'gray',
          kind: 'filler',
          text: `配音约 ${estimatedSeconds} 秒，比有效片段（${usableSeconds} 秒）长 ${round1(estimatedSeconds - usableSeconds)} 秒，排时间时优先让后镜提前，画面仍不足时会插补镜`,
        });
      }
      slots.push({
        index,
        text: line.text,
        paragraph: line.paragraph,
        sellingPointIds: line.sellingPointIds,
        kind: 'shot',
        group: chosen.group,
        material,
        score: chosen.rank === 0 ? null : chosen.score,
        rank: chosen.rank === 0 ? null : chosen.rank,
        pick: pickReason,
        estimatedSeconds,
        usableSeconds,
        candidates: eligibleRanked.slice(0, 10).map(item => ({
          code: item.group.code,
          score: item.score,
          rank: item.rank,
          group: item.group.items[0]?.group ?? '',
          wide: item.group.wide,
          wideExperience: item.group.wideExperience,
        })),
        flags,
      });
      draftCodes.add(chosen.group.code);
      if (chosen.group.isVo === false) draftNonVo.add(chosen.group.code);
    }

    if (skip) return skip;
    const plannedSlots: ViralPlannedSlot[] = slots.map(slot => ({
      index: slot.index,
      text: slot.text,
      paragraph: slot.paragraph,
      sellingPointIds: slot.sellingPointIds,
      kind: slot.kind,
      code: slot.group.code,
      material: slot.material,
      score: slot.score,
      rank: slot.rank,
      pick: slot.pick,
      estimatedSeconds: slot.estimatedSeconds,
      usableSeconds: slot.usableSeconds,
      candidates: slot.candidates,
      flags: slot.flags,
    }));
    const codes = plannedSlots.map(slot => slot.code);
    const fitScores = plannedSlots.filter(slot => slot.kind === 'shot' && slot.score !== null).map(slot => slot.score!);
    const film: ViralPlannedFilm = {
      id: `${scriptItem.id}-${copy}`,
      scriptId: scriptItem.id,
      scriptIndex,
      templateName: scriptItem.templateName ?? null,
      platform: scriptItem.platform,
      copy,
      formula: codes.join(' '),
      codes,
      slots: plannedSlots,
      flags: [],
      estimatedSeconds: round1(plannedSlots.reduce((total, slot) => total + slot.estimatedSeconds, 0) + VIRAL_TAIL_SEC),
      avgFit: fitScores.length ? round1(fitScores.reduce((total, score) => total + score, 0) / fitScores.length) : null,
    };
    return { film, nonVo: draftNonVo };
  }
}

/** 整批重合度报告。 */
function buildReport(
  films: readonly ViralPlannedFilm[],
  options: ResolvedOptions,
  usage: Map<string, number>,
  nonVoGroups: readonly ShotGroup[],
  scriptCount: number,
): ViralPlannerReport {
  const buckets: ViralSharedDistributionBucket[] = [0, 1, 2, 3].map(shared => ({ shared, count: 0, pct: 0 }));
  const pairCount = { value: 0 };
  let maxSharedNonVo = 0;
  let capViolations = 0;
  let sameScriptViolations = 0;
  const closestPairs: ViralOverlapPair[] = [];

  const nonVoOf = (film: ViralPlannedFilm): Set<string> =>
    new Set(film.slots.filter(slot => slot.kind === 'shot').map(slot => slot.code));

  for (let a = 0; a < films.length; a += 1) {
    for (let b = a + 1; b < films.length; b += 1) {
      const left = films[a]!;
      const right = films[b]!;
      const sameScript = left.scriptId === right.scriptId;
      const leftNonVo = nonVoOf(left);
      const rightNonVo = nonVoOf(right);
      let sharedNonVo = 0;
      for (const code of leftNonVo) if (rightNonVo.has(code)) sharedNonVo += 1;
      if (sameScript) {
        const nonVoLines = left.slots.filter(slot => slot.kind === 'shot').length;
        if (sharedNonVo > Math.floor(nonVoLines / 2)) sameScriptViolations += 1;
      } else {
        pairCount.value += 1;
        buckets[Math.min(sharedNonVo, 3)]!.count += 1;
        maxSharedNonVo = Math.max(maxSharedNonVo, sharedNonVo);
        if (sharedNonVo > options.cap) capViolations += 1;
      }
      // 素材重合 70% + 顺序 20%；配乐 5% 和封面底图 5% 还没定，按 0 算。
      // 公式在 overlap.ts 里只写一次，审表里的导入脚本表基线也用同一份。
      const overlap = pairOverlap(left.codes, right.codes);
      closestPairs.push({ a: left.id, b: right.id, sameScript, overlapPct: overlap.overlapPct, sharedNonVo });
    }
  }

  for (const bucket of buckets) {
    bucket.pct = pairCount.value ? round1((bucket.count / pairCount.value) * 100) : 0;
  }
  const closest = [...closestPairs]
    .sort((left, right) => right.overlapPct - left.overlapPct || naturalCompare(left.a, right.a) || naturalCompare(left.b, right.b))
    .slice(0, 5);
  const overlapWarnings = closest
    .filter(pair => pair.overlapPct >= VIRAL_OVERLAP_WARN_PCT)
    .map(pair => `提醒：成片 ${pair.a} 和 ${pair.b} 重合度 ${pair.overlapPct}%，达到 70% 以上，请留意；这不等于平台查重结果。`);

  const openingKinds = new Set(films.map(film => film.slots[0]?.code).filter((code): code is string => !!code)).size;
  const shotUsage: ViralShotUsage[] = nonVoGroups
    .map(group => ({ code: group.code, uses: usage.get(group.code) ?? 0 }))
    .filter(item => item.uses > 0)
    .sort((left, right) => right.uses - left.uses || naturalCompare(left.code, right.code));
  const maxShotUses = shotUsage.length ? shotUsage[0]!.uses : 0;

  const flagCounts = { red: 0, yellow: 0, gray: 0 };
  for (const film of films) {
    for (const flag of film.flags) flagCounts[flag.level] += 1;
    for (const slot of film.slots) {
      for (const flag of slot.flags) flagCounts[flag.level] += 1;
    }
  }

  return {
    filmCount: films.length,
    scriptCount,
    sharedNonVoDistribution: buckets,
    sharedNonVoPairCount: pairCount.value,
    maxSharedNonVo,
    capViolations,
    sameScriptViolations,
    openingKinds,
    maxShotUses,
    shotUsage: shotUsage.slice(0, 12),
    closestPairs: closest,
    overlapWarnings,
    overlapNotes: [
      '重合度 = 素材重合 70% + 顺序 20% + 配乐 5% + 封面底图 5%；审脚本表时配乐和封面还没定，这两项按 0 算。',
      '重合度只用来看这一批内部的相似程度，不等于平台查重结果。',
    ],
    flagCounts,
  };
}
