/**
 * 统一素材资料视图（票 02）。
 *
 * 按「素材身份」（任务内 projectId + contentFingerprint）去重，一条素材一条记录；
 * 它的全部来源绑定（含旧编号别名、旧文件名口径）、当前资料集合的有效值、来源绑定
 * 与人工覆盖都保留在下面，供素材详情、预览和后续文件夹/脚本环节统一读取。
 *
 * 只读入口：不发起模型调用、不重排成片；写入仍走各自既有模块。
 * 旧的素材索引（material-bindings）与素材说明（material-notes）保持原样，由本模块
 * 以兼容方式组合，旧消费方不用迁移。
 *
 * 字段级写入约定（后续票沿用，不另造一套）：
 * - 说明、卖点、动作、口播判断走 material-notes 的 profile：人工值追加 origin=manual
 *   的新 revision，AI 只更新未被人工覆盖的字段（现有 commit 比较 origin 与 expectedProfileId）。
 * - 用途文件夹（票 04 起）按当前资料集合＋素材身份保存，空集合也是有效人工覆盖；
 *   与说明、范围分开版本化，改用途不能把整份资料标成人工或阻止其他字段补齐。
 * - 有效片段走 asset-ranges 的人工区间，按 assetId 生效；编号/平台走绑定层的显式映射。
 * - 任何读取都以素材身份聚合来源；同素材多个旧人工值按最近修订取当前值，历史修订保留。
 */
import type Database from 'better-sqlite3';
import { readFrozenAssetPreviewProxy } from '../preview-proxy/store.ts';
import type { ViralPlatform } from '../viral/platforms.ts';
import type { BatchAssetStatus, BatchAssetSourceKind } from '../assets.ts';
import {
  listAssetSourcesForAssets,
  type BatchAssetSourceHealth,
  type BatchAssetSourceView,
} from '../media-catalog.ts';
import { getFormulaMaterialIndex, type FormulaAssetBinding, type FormulaMaterialIndex } from './material-bindings.ts';
import {
  FORMULA_MATERIAL_CONTENT_FIELDS,
  manualFieldsFromProvenance,
  readFormulaMaterialNotes,
  type FormulaMaterialContent,
  type FormulaMaterialContentField,
  type FormulaMaterialNoteItem,
  type FormulaMaterialSpeechView,
} from './material-notes.ts';
import { readFormulaAssetRanges } from './asset-ranges.ts';
import { readFormulaInputs } from './import-store.ts';
import { getFormulaCollection } from './collection-store.ts';
import { readFormulaInputEditing } from './input-editing.ts';
import { parseMaterialFilename } from './parse.ts';
import { normalizeViralPlatforms, VIRAL_PLATFORMS } from '../viral/platforms.ts';
import { readFormulaMaterialFolderAssignments } from './material-folder-store.ts';
import type { FormulaMaterialFolder, FormulaMaterialFolderClassificationView } from './material-folders.ts';
import type { FormulaSavedAssetRanges } from './range-contract.ts';
import { alignRangeInwardToFrames } from '../../media-core/render-contract.ts';
import { readFormulaMaterialDetailAssignments } from './material-detail-store.ts';
import {
  readFormulaMaterialSpeechReferencesForCollection,
  type FormulaMaterialSpeechReference,
  type FormulaMaterialVoiceType,
  type FormulaMaterialVoiceTypeSource,
} from './material-speech-reference.ts';

/** 来源级的旧文件名口径：与结构化资料分开保留，只作兼容来源。 */
export interface FormulaMaterialViewFilenameFacts {
  logicalCode: string | null;
  voLine: string | null;
  wide: boolean;
  wideExperience: boolean;
  group: string;
  platforms: ViralPlatform[];
  excludedReason: 'preview' | null;
}

/** 来源级的生效口径：结构化资料优先，无更明确资料时继承同素材既有资料。 */
export interface FormulaMaterialViewSource {
  bindingId: string;
  assetId: string;
  contentFingerprint: string;
  /** 对应来源行 id；没有来源行（旧快照/异常数据）时为 null。 */
  sourceId: string | null;
  /** 来源类型：原路径 linked、托管副本 managed 或模块 4 产物。 */
  sourceKind: BatchAssetSourceKind | null;
  /** 该来源最近一次核验的健康状态；界面据此区分离线/已变化。 */
  health: BatchAssetSourceHealth;
  sourceName: string;
  sourcePath: string;
  logicalCode: string | null;
  /** 文件名里读到的编号；与生效编号不一致时是可核对的兼容冲突。 */
  filenameCode: string | null;
  excluded: boolean;
  excludedReason: FormulaAssetBinding['excludedReason'];
  available: boolean;
  /** 旧平台标注（素材表字段优先，否则文件名第 4 段，再继承同素材资料）。 */
  group: string;
  platforms: ViralPlatform[];
  /** 口播台词＝计划让演员说的话；实际原声在 speech 里，两者不混。 */
  plannedLine: string | null;
  voiceOver: boolean;
  wide: boolean;
  wideExperience: boolean;
  /** 原声事实：口播来源的实际识别结果与有效区间；非口播为 null。 */
  speech: FormulaMaterialSpeechView | null;
  filename: FormulaMaterialViewFilenameFacts;
  /** 素材表来源（旧表格资料）。 */
  table: FormulaMaterialNoteItem['source']['table'];
  observation?: { description: string; sellingPoints: string[] };
  stale: boolean;
}

export interface FormulaMaterialViewCode {
  logicalCode: string;
  defined: boolean;
  description: string;
  candidateAssetIds: string[];
  referencedBy: string[];
  status: 'available' | 'missing_file' | 'undefined';
}

export interface FormulaMaterialViewItem {
  /** 素材身份：任务内按内容指纹唯一，与文件名、路径、文件夹无关。 */
  assetId: string;
  contentFingerprint: string;
  status: BatchAssetStatus;
  /** 至少有一个来源副本可用且未归档。 */
  available: boolean;
  /** 仅供播放器使用，不影响正式候选。 */
  offlineProxyAvailable?: boolean;
  disabled: boolean;
  sources: FormulaMaterialViewSource[];
  /** 旧编号别名与素材表定义/脚本引用，按本素材身份聚合。 */
  codes: FormulaMaterialViewCode[];
  /** 当前有效说明：同素材多个旧人工值按最近修订解析。 */
  description: string;
  descriptionOrigin: 'ai' | 'manual' | 'table' | 'filename' | null;
  descriptionBasis: string | null;
  /** 素材分组：来自素材表或旧文件名，只作内容分组，不是用途文件夹。 */
  group: string;
  /** 当前有效说明所在的绑定；人工编辑说明时以它的 profile 版本为准。 */
  descriptionBindingId: string | null;
  descriptionProfileId: string | null;
  category: string;
  sellingPoints: string[];
  actions: string[];
  speech: 'yes' | 'no' | 'unknown';
  voiceOver: boolean;
  voiceType: FormulaMaterialVoiceType;
  voiceTypeSource: FormulaMaterialVoiceTypeSource;
  voiceOverOrigin: 'manual' | 'facts';
  /** 计划让演员说的话；与实际原声分开。 */
  plannedLine: string | null;
  /** 下游统一消费的原声引用；没有真实可用原声时为 null。 */
  speechReference: FormulaMaterialSpeechReference | null;
  wide: boolean;
  wideExperience: boolean;
  /** 素材级有效平台限制；人工值会同步到全部来源。 */
  platforms: ViralPlatform[];
  platformsOrigin: 'manual' | 'source';
  /** 平台与镜头类型人工覆盖的字段级版本；从未人工保存为 0。 */
  detailsRevision: number;
  /** 有效片段：当前人工区间优先，否则采用已保存的版本化自动边界。 */
  usableInUs: number | null;
  usableOutUs: number | null;
  /** 工作台登记的原片时长；人工边界只认它，代理容器时长不能替代。 */
  mediaDurationUs: number | null;
  /** Which persisted fact currently supplies the effective range. */
  usableRangeOrigin: 'manual' | 'automatic' | 'speech' | 'legacy_analysis' | null;
  /** 人工区间完整快照；有效编辑与撤销都按它的 revision/id 校验。 */
  range: FormulaSavedAssetRanges | null;
  /** Current manual ranges are additionally projected to inward-aligned render frames. */
  rangeStatus: FormulaMaterialRangeStatus;
  manualRangeIssue: string | null;
  analysis: FormulaMaterialNoteItem['analysis'];
  automaticBoundary?: FormulaMaterialNoteItem['automaticBoundary'];
  /** 用途文件夹；旧资料没有该字段时为空集合（票 04 起写入）。 */
  folders: FormulaMaterialFolder[];
  /** 用途集合自己的字段级版本；从未人工保存为 0。 */
  foldersRevision: number;
  /** manual 表示人工用途（包括明确清空）；null 表示从未人工改过。 */
  foldersOrigin: 'manual' | 'ai' | null;
  /** 最近一次自动归类结果；人工用途在 notes 层合成 status='manual'。 */
  classification: FormulaMaterialFolderClassificationView | null;
  /** 显式分析时这段素材是否还需要模型（缺画面或缺可补的归类）。 */
  needsModel: boolean;
  stale: boolean;
}

export type FormulaMaterialRangeStatus =
  | 'current' | 'cleared' | 'stale_content' | 'unsupported_multiple' | 'invalid' | null;

export interface FormulaMaterialView {
  revision: number;
  collectionId: string | null;
  editable: boolean;
  items: FormulaMaterialViewItem[];
  /** 编号级汇总：素材表定义、可用候选、脚本引用；与旧素材索引一致。 */
  codes: FormulaMaterialIndex['codes'];
}

interface ProfileRow {
  id: string; bindingId: string; revision: number; origin: 'ai' | 'manual';
  contentJson: string; provenanceJson: string; createdAt: string;
}

interface ParsedProfile {
  row: ProfileRow;
  content: FormulaMaterialContent;
  manualFields: FormulaMaterialContentField[];
}

interface AssetRow {
  assetId: string; status: BatchAssetStatus; contentFingerprint: string;
}

function bindingFilenameFacts(binding: FormulaAssetBinding & { available: boolean }): FormulaMaterialViewFilenameFacts {
  const parsed = parseMaterialFilename(binding.sourceName);
  return {
    logicalCode: parsed.logicalCode,
    voLine: parsed.voLine,
    wide: parsed.wide,
    wideExperience: parsed.wideExperience,
    group: parsed.group,
    platforms: parsed.platforms,
    excludedReason: parsed.excludedReason,
  };
}

function sourceBasename(value: string): string {
  return value.replaceAll('\\', '/').split('/').filter(Boolean).at(-1) ?? value;
}

/**
 * 为一条绑定选择要展示的来源行。
 *
 * 优先选择健康来源，因此同一素材存在健康同内容副本时不会因为某条旧路径
 * 离线而误报整体不可用；没有健康来源时回落到与绑定文件名最匹配的离线/
 * 已变化来源，界面才能把「重新定位原片」指向正确的来源。
 */
function chooseSourceForBinding(
  binding: FormulaAssetBinding,
  sources: readonly BatchAssetSourceView[],
): BatchAssetSourceView | null {
  const linked = sources.filter(source => source.sourceKind === 'linked');
  const managed = sources.filter(source => source.sourceKind !== 'linked');
  const matchingLinked = linked.filter(source => (
    source.locationJson.kind === 'linked'
    && sourceBasename(source.locationJson.absolutePath).toLocaleLowerCase() === binding.sourceName.toLocaleLowerCase()
  ));
  const ordered = [
    ...matchingLinked.filter(source => source.health === 'healthy'),
    ...linked.filter(source => source.health === 'healthy' && !matchingLinked.includes(source)),
    ...managed.filter(source => source.health === 'healthy'),
    ...matchingLinked,
    ...linked.filter(source => !matchingLinked.includes(source)),
    ...managed,
  ];
  return ordered[0] ?? null;
}

/** 表格字段读取：从素材表原始字段读结构化事实；路径/链接列不进入对外资料。 */
function tableFacts(fields: Record<string, string> | undefined): { group: string; platforms: ViralPlatform[]; plannedLine: string | null } | null {
  if (!fields) return null;
  const first = (names: readonly string[]) => {
    for (const name of names) {
      const value = fields[name]?.trim();
      if (value) return value;
    }
    return null;
  };
  const group = (first(['素材分组', '分组', '镜头分组']) ?? '').slice(0, 100);
  const platforms = normalizeViralPlatforms(first(['平台标注', '平台', '发布平台']));
  const plannedLine = (first(['口播台词', '台词', '脚本台词', '旁白']) ?? '').slice(0, 300) || null;
  if (!group && !platforms.length && !plannedLine) return null;
  return { group, platforms, plannedLine };
}

/**
 * 读取当前资料集合的统一素材资料视图。纯读：不触发模型调用、不重排成片。
 */
/**
 * 读取统一素材资料视图。
 *
 * `assetId` 只用于保存这类「只改一条」的场景：仍然按同一套规则计算，
 * 但只返回这一条素材，避免为了回显一条记录去构建、传输整批素材。
 */
export function readFormulaMaterialView(db: Database.Database, projectId: string, batchId: string,
  options: { assetId?: string } = {}): FormulaMaterialView {
  const index = getFormulaMaterialIndex(db, projectId, batchId);
  const notes = readFormulaMaterialNotes(db, projectId, batchId);
  const ranges = readFormulaAssetRanges(db, projectId, batchId);
  const inputs = readFormulaInputs(db, projectId, batchId);
  const collection = getFormulaCollection(db, projectId, batchId) ?? null;
  const editing = readFormulaInputEditing(db, projectId, batchId);

  const definitions = new Map((inputs.materials?.rows ?? []).flatMap(row => 'logicalCode' in row ? [[row.logicalCode, row] as const] : []));
  const codeIndex = new Map(index.codes.map(code => [code.logicalCode, code]));

  const notesByBinding = new Map(notes.items.map(item => [item.bindingId, item]));
  const assetIds = [...new Set(index.bindings.map(binding => binding.assetId))];
  const assetRows = assetIds.length ? db.prepare(`SELECT a.id AS assetId, a.status, a.contentFingerprint FROM live_mixcut_assets a
    WHERE a.id IN (${assetIds.map(() => '?').join(',')})`).all(...assetIds) as AssetRow[] : [];
  const assets = new Map(assetRows.map(row => [row.assetId, row]));
  const assetDurationRows = assetIds.length ? db.prepare(`SELECT id, mediaJson FROM live_mixcut_assets
    WHERE id IN (${assetIds.map(() => '?').join(',')})`).all(...assetIds) as Array<{ id: string; mediaJson: string }> : [];
  const registeredDurations = new Map<string, number>();
  for (const row of assetDurationRows) {
    try {
      const media = JSON.parse(row.mediaJson) as { durationUs?: number; durationSec?: number };
      const durationUs = Number.isSafeInteger(media.durationUs) && (media.durationUs as number) > 0
        ? media.durationUs as number
        : typeof media.durationSec === 'number' && media.durationSec > 0 ? Math.round(media.durationSec * 1_000_000) : 0;
      if (durationUs > 0) registeredDurations.set(row.id, durationUs);
    } catch {
      // 损坏的登记资料按未知处理，由界面给出原因。
    }
  }
  const sourcesByAsset = listAssetSourcesForAssets(db, assetIds);
  const folderAssignments = collection
    ? readFormulaMaterialFolderAssignments(db, collection.id, assetIds)
    : new Map();
  const detailAssignments = collection
    ? readFormulaMaterialDetailAssignments(db, collection.id, assetIds)
    : new Map();
  const speechReferences = collection
    ? readFormulaMaterialSpeechReferencesForCollection(db, collection.id, assetIds)
    : new Map<string, FormulaMaterialSpeechReference>();

  // 同素材多个来源的人工值按最近修订解析。AI 会在某个绑定上继续写新 profile，
  // 所以不能只取「最新一条」；人工改过的字段必须在素材身份范围内优先。
  const profileRows = collection && assetIds.length ? db.prepare(`SELECT p.id, p.bindingId, p.revision, p.origin, p.contentJson, p.provenanceJson, p.createdAt
    FROM live_mixcut_formula_material_profiles p
    JOIN live_mixcut_formula_asset_bindings b ON b.id = p.bindingId
    WHERE b.collectionId = ? AND b.assetId IN (${assetIds.map(() => '?').join(',')})
    ORDER BY p.createdAt DESC, p.revision DESC, p.id DESC`)
    .all(collection.id, ...assetIds) as ProfileRow[] : [];
  const profilesByAsset = new Map<string, ParsedProfile[]>();
  for (const row of profileRows) {
    const binding = index.bindings.find(item => item.id === row.bindingId);
    if (!binding) continue;
    const parsed: ParsedProfile = {
      row,
      content: JSON.parse(row.contentJson) as FormulaMaterialContent,
      manualFields: manualFieldsFromProvenance(
        row.origin,
        JSON.parse(row.provenanceJson) as Record<string, unknown>,
      ),
    };
    profilesByAsset.set(binding.assetId, [...(profilesByAsset.get(binding.assetId) ?? []), parsed]);
  }
  const latestProfile = new Map<string, ParsedProfile>();
  const effectiveProfileFields = new Map<string, Record<FormulaMaterialContentField, ParsedProfile>>();
  for (const [assetId, profiles] of profilesByAsset) {
    latestProfile.set(assetId, profiles[0]);
    const selected = {} as Record<FormulaMaterialContentField, ParsedProfile>;
    for (const field of FORMULA_MATERIAL_CONTENT_FIELDS) {
      selected[field] = profiles.find(profile => profile.row.origin === 'manual'
        && profile.manualFields.includes(field)) ?? profiles[0];
    }
    effectiveProfileFields.set(assetId, selected);
  }

  const rangeByAsset = new Map(ranges.items.map(item => [item.assetId, item.saved]));
  const items = new Map<string, FormulaMaterialViewItem>();
  const anchorBindingByAsset = new Map<string, string>();

  // 第一遍：先建来源骨架，并把每个身份的「锚点」找出来——
  // 有表格资料的来源优先，其次是有明确文件名资料的来源；原文件名来源可以继承它。
  const skeleton = new Map<string, FormulaMaterialViewSource>();
  const rankOf = (source: FormulaMaterialViewSource): number => {
    if (source.table) return 3;
    if (source.filename.logicalCode && (source.filename.voLine || source.filename.group || source.filename.platforms.length)) return 2;
    if (source.filename.logicalCode) return 1;
    return 0;
  };
  const anchorByAsset = new Map<string, FormulaMaterialViewSource>();
  for (const binding of index.bindings) {
    const note = notesByBinding.get(binding.id)!;
    const filename = bindingFilenameFacts(binding);
    const definition = binding.logicalCode ? definitions.get(binding.logicalCode) : undefined;
    const table = tableFacts(definition?.fields);
    const voiceOver = note.voiceOver;
    const chosenSource = chooseSourceForBinding(binding, sourcesByAsset.get(binding.assetId) ?? []);
    const source: FormulaMaterialViewSource = {
      bindingId: binding.id,
      assetId: binding.assetId,
      contentFingerprint: binding.contentFingerprint,
      sourceId: chosenSource?.id ?? null,
      sourceKind: chosenSource?.sourceKind ?? null,
      health: chosenSource?.health ?? 'offline',
      sourceName: binding.sourceName,
      sourcePath: binding.sourcePath,
      logicalCode: binding.logicalCode,
      filenameCode: filename.logicalCode,
      excluded: Boolean(binding.excludedReason),
      excludedReason: binding.excludedReason,
      available: binding.available,
      group: table?.group ?? filename.group,
      platforms: table?.platforms ?? filename.platforms,
      plannedLine: table?.plannedLine ?? filename.voLine,
      voiceOver,
      wide: filename.wide,
      wideExperience: filename.wideExperience,
      speech: note.speech,
      filename,
      table: definition ? note.source.table : null,
      observation: note.analysis?.sellingPoints ? {
        description: note.analysis.description, sellingPoints: note.analysis.sellingPoints,
      } : undefined,
      stale: note.stale,
    };
    skeleton.set(binding.id, source);
    const currentAnchor = anchorByAsset.get(binding.assetId);
    if (!currentAnchor || rankOf(source) > rankOf(currentAnchor)) {
      anchorByAsset.set(binding.assetId, source);
      anchorBindingByAsset.set(binding.assetId, binding.id);
    }
  }
  // 第二遍：把没有更明确资料的来源接到锚点上，避免原文件名来源排在前头丢资料。
  for (const binding of index.bindings) {
    const note = notesByBinding.get(binding.id)!;
    const source = skeleton.get(binding.id)!;
    const anchor = anchorByAsset.get(binding.assetId);
    const hasOwn = source.table !== null || source.filename.logicalCode !== null
      || source.group !== '' || source.platforms.length > 0 || source.plannedLine !== null;
    if (!hasOwn && anchor && anchor.bindingId !== source.bindingId) {
      source.group = anchor.group;
      source.platforms = anchor.platforms;
      source.plannedLine = anchor.plannedLine;
      source.voiceOver = anchor.voiceOver;
      source.wide = anchor.wide;
      source.wideExperience = anchor.wideExperience;
    }
    const detailAssignment = detailAssignments.get(binding.assetId);
    if (detailAssignment?.platforms !== null && detailAssignment?.platforms !== undefined) {
      source.platforms = [...detailAssignment.platforms];
    }
    if (detailAssignment?.voiceOver !== null && detailAssignment?.voiceOver !== undefined) {
      source.voiceOver = detailAssignment.voiceOver;
    }
    const assetRow = assets.get(binding.assetId);
    const current = items.get(binding.assetId);
    const filename = bindingFilenameFacts(binding);
    if (current) {
      current.sources.push(source);
      current.available ||= binding.available;
      current.disabled ||= binding.excludedReason === 'disabled';
      current.stale ||= note.stale;
    } else {
      // 素材级类型与全景取锚点来源（资料最全的那份），不取第一条来源。
      const anchorForAsset = anchorByAsset.get(binding.assetId) ?? source;
      const anchorNote = notesByBinding.get(anchorForAsset.bindingId) ?? note;
      const profile = latestProfile.get(binding.assetId);
      const effectiveFields = effectiveProfileFields.get(binding.assetId);
      const descriptionProfile = effectiveFields?.description ?? profile;
      const detailAssignment = detailAssignments.get(binding.assetId);
      let description = '';
      let descriptionOrigin: FormulaMaterialViewItem['descriptionOrigin'] = null;
      let descriptionBasis: string | null = null;
      let category = '';
      let sellingPoints: string[] = [];
      let actions: string[] = [];
      const speech: FormulaMaterialViewItem['speech'] = anchorNote.voiceType;
      if (profile && descriptionProfile) {
        const provenance = JSON.parse(descriptionProfile.row.provenanceJson) as Record<string, unknown>;
        const manualDescription = descriptionProfile.row.origin === 'manual'
          && descriptionProfile.manualFields.includes('description');
        description = descriptionProfile.content.description;
        descriptionOrigin = manualDescription ? 'manual' : 'ai';
        descriptionBasis = manualDescription ? 'manual'
          : typeof provenance.basis === 'string' ? provenance.basis : descriptionProfile.row.origin;
        // 同一素材的说明、类别、卖点和动作分别按字段取人工覆盖；没有人工覆盖的
        // 字段继续用最近一次 AI/旧资料，不能被其他来源的迟到 AI 整份盖掉。
        category = (effectiveFields?.category ?? profile).content.category;
        sellingPoints = (effectiveFields?.sellingPoints ?? profile).content.sellingPoints;
        actions = (effectiveFields?.actions ?? profile).content.actions;
      } else if (note.analysis) {
        description = note.analysis.description;
        descriptionOrigin = 'ai';
        descriptionBasis = 'video_frames';
      } else if (note.source.table?.fields['画面描述']) {
        description = note.source.table.fields['画面描述'];
        descriptionOrigin = 'table';
        descriptionBasis = 'material_table';
      } else if (filename.voLine) {
        description = `口播镜头「${filename.voLine}」（来自文件名）；画面内容以实际画面为准。`;
        descriptionOrigin = 'filename';
        descriptionBasis = 'filename';
      }
      const saved = rangeByAsset.get(binding.assetId);
      const folderAssignment = folderAssignments.get(binding.assetId);
      let usableInUs: number | null = null;
      let usableOutUs: number | null = null;
      let usableRangeOrigin: FormulaMaterialViewItem['usableRangeOrigin'] = null;
      let rangeStatus: FormulaMaterialRangeStatus = null;
      let manualRangeIssue: string | null = null;
      if (saved && saved.contentFingerprint !== binding.contentFingerprint) {
        rangeStatus = 'stale_content';
        manualRangeIssue = '人工有效片段属于旧内容，不能作为当前生效范围';
      } else if (saved && saved.ranges.length === 0) {
        rangeStatus = 'cleared';
      } else if (saved && saved.ranges.length > 1) {
        rangeStatus = 'unsupported_multiple';
        manualRangeIssue = '本版只支持一个连续人工有效片段，不能把多段范围拼成一段';
      } else if (saved) {
        const manualDurationUs = saved.mediaDurationUs ?? anchorNote.analysis?.durationUs ?? null;
        const aligned = manualDurationUs && manualDurationUs > 0
          ? alignRangeInwardToFrames({ startUs: saved.ranges[0].inUs, endUs: saved.ranges[0].outUs },
            manualDurationUs)
          : null;
        if (aligned) {
          rangeStatus = 'current';
          usableInUs = aligned.startUs;
          usableOutUs = aligned.endUs;
          usableRangeOrigin = 'manual';
        } else {
          rangeStatus = 'invalid';
          manualRangeIssue = '人工有效片段无效、超出原片或不足 13 个完整输出帧';
        }
      }
      if (usableRangeOrigin === null && anchorNote.automaticBoundary) {
        usableInUs = anchorNote.automaticBoundary.startUs;
        usableOutUs = anchorNote.automaticBoundary.endUs;
        if (usableInUs !== null && usableOutUs !== null) usableRangeOrigin = 'automatic';
      }
      if (usableRangeOrigin === null && anchorNote.voiceType === 'yes' && anchorNote.speech?.status === 'transcribed'
        && anchorNote.speech.inUs !== null && anchorNote.speech.outUs !== null) {
        // 口播继续按实际原声取段；新增的视觉观察只用于用途和说明，不改变口播区间。
        usableInUs = anchorNote.speech.inUs;
        usableOutUs = anchorNote.speech.outUs;
        usableRangeOrigin = 'speech';
      }
      if (usableRangeOrigin === null && anchorNote.voiceType !== 'yes' && anchorNote.analysis) {
        usableInUs = anchorNote.analysis.usableInUs;
        usableOutUs = anchorNote.analysis.usableOutUs;
        if (usableInUs !== null && usableOutUs !== null && usableOutUs > usableInUs) {
          usableRangeOrigin = 'legacy_analysis';
        } else {
          usableInUs = null;
          usableOutUs = null;
        }
      }
      items.set(binding.assetId, {
        assetId: binding.assetId,
        contentFingerprint: binding.contentFingerprint,
        status: assetRow?.status ?? 'offline',
        available: binding.available,
        disabled: binding.excludedReason === 'disabled',
        sources: [source],
        codes: [],
        description, descriptionOrigin, descriptionBasis,
        group: anchorForAsset.group,
        descriptionBindingId: descriptionProfile?.row.bindingId
          ?? anchorBindingByAsset.get(binding.assetId) ?? source.bindingId,
        // 详情保存以该绑定最新 profile 做并发校验；人工字段本身仍按素材身份读取。
        descriptionProfileId: notesByBinding.get(descriptionProfile?.row.bindingId ?? '')?.profile?.id
          ?? descriptionProfile?.row.id ?? null,
        category, sellingPoints, actions, speech,
        voiceOver: anchorNote.voiceType === 'yes',
        voiceType: anchorNote.voiceType,
        voiceTypeSource: anchorNote.voiceTypeSource,
        voiceOverOrigin: anchorNote.voiceTypeSource === 'manual' ? 'manual' : 'facts',
        plannedLine: anchorNote.plannedLine,
        speechReference: speechReferences.get(binding.assetId) ?? null,
        wide: anchorForAsset.wide, wideExperience: anchorForAsset.wideExperience,
        platforms: detailAssignment?.platforms ?? anchorForAsset.platforms,
        platformsOrigin: detailAssignment?.platforms === null || detailAssignment?.platforms === undefined ? 'source' : 'manual',
        detailsRevision: detailAssignment?.revision ?? 0,
        usableInUs, usableOutUs, usableRangeOrigin,
        mediaDurationUs: registeredDurations.get(binding.assetId) ?? null,
        range: saved ?? null,
        rangeStatus,
        manualRangeIssue,
        analysis: anchorNote.analysis,
        folders: folderAssignment?.folders ?? [],
        foldersRevision: folderAssignment?.revision ?? 0,
        foldersOrigin: folderAssignment?.origin ?? null,
        classification: note.classification,
        needsModel: anchorNote.needsModel,
        automaticBoundary: anchorNote.automaticBoundary,
        stale: anchorNote.stale,
      });
    }
  }

  // 编号别名与引用按素材身份聚合（包括没有可用候选的旧别名）。
  for (const binding of index.bindings) {
    const item = items.get(binding.assetId);
    if (!item) continue;
    if (!binding.logicalCode) continue;
    if (item.codes.some(code => code.logicalCode === binding.logicalCode)) continue;
    const indexCode = codeIndex.get(binding.logicalCode);
    const definition = definitions.get(binding.logicalCode);
    item.codes.push({
      logicalCode: binding.logicalCode,
      defined: Boolean(definition),
      description: definition?.fields['画面描述'] ?? '',
      candidateAssetIds: indexCode?.candidateAssetIds ?? [],
      referencedBy: indexCode?.referencedBy ?? [],
      status: indexCode?.status ?? 'undefined',
    });
  }
  for (const item of items.values()) {
    item.codes.sort((a, b) => a.logicalCode.localeCompare(b.logicalCode, 'en', { numeric: true }));
  }
  // 同一素材的多个旧来源可能一条是 VO 别名、一条是普通编号。类型和计划台词属于
  // 素材身份，不能由锚点碰巧选中的那条绑定决定；否则同一段口播会因导入顺序丢台词。
  for (const item of items.values()) {
    const notes = item.sources.flatMap(source => {
      const note = notesByBinding.get(source.bindingId);
      return note ? [note] : [];
    });
    // 素材身份汇总的明确优先级：人工类型（口播或非口播）最高；其次是有计划台词
    // 或旧 VO 编号的口播资料；再次是待判断；最后才是旧编号按非口播的兼容推断。
    // 不能让后导入的 VO 别名把人工明确标成「画面镜头」的素材改回口播。
    const priorityOf = (note: FormulaMaterialNoteItem): number => {
      if (note.voiceTypeSource === 'manual') return 6;
      if (note.voiceType === 'yes') return 5;
      if (note.voiceType === 'unknown') return 3;
      return 1;
    };
    const chosenVoice = notes.reduce<FormulaMaterialNoteItem | null>((chosen, note) =>
      !chosen || priorityOf(note) > priorityOf(chosen) ? note : chosen, null);
    const planned = item.plannedLine ?? item.sources
      .filter(source => source.plannedLine)
      .sort((left, right) => Number(Boolean(right.table)) - Number(Boolean(left.table)))[0]?.plannedLine ?? null;
    const voiceType = chosenVoice?.voiceType ?? item.voiceType;
    item.voiceType = voiceType;
    item.voiceTypeSource = chosenVoice?.voiceTypeSource ?? item.voiceTypeSource;
    item.voiceOver = voiceType === 'yes';
    item.speech = voiceType;
    item.plannedLine = planned;
    // 平台限制属于素材身份下的显式资料：同一内容有多个来源时保留全部明确标注。
    // 没有平台信息的重复路径不能把已有平台限定放宽成不限，人工覆盖仍优先。
    const manualPlatforms = detailAssignments.get(item.assetId)?.platforms;
    if (manualPlatforms === null || manualPlatforms === undefined) {
      // 预览／缺失副本不是正式候选，也不能借它的平台标注缩小或放宽正式素材。
      const explicit = item.sources
        .filter(source => source.available && !source.excluded)
        .flatMap(source => source.platforms);
      item.platforms = explicit.length ? VIRAL_PLATFORMS.filter(platform => explicit.includes(platform)) : [];
    }
  }
  // 统一视图按来源路径排序，与旧素材索引同一展示顺序。
  const ordered = [...items.values()].sort((a, b) => {
    const left = a.sources.map(source => source.sourcePath).sort()[0] ?? '';
    const right = b.sources.map(source => source.sourcePath).sort()[0] ?? '';
    return left < right ? -1 : left > right ? 1 : 0;
  });
  const scoped = options.assetId ? ordered.filter(item => item.assetId === options.assetId) : ordered;
  for (const item of scoped) {
    if (!item.available && item.status !== 'archived' && item.sources.some(source => !source.excluded)
      && readFrozenAssetPreviewProxy(db, projectId, item.assetId, item.contentFingerprint)) {
      item.offlineProxyAvailable = true;
    }
  }
  // 资料版本取用途集合版本：说明、片段、平台、类型、编号和用途变化都会推进它，
  // 下游不能只凭导入版本判断资料是否仍是同一份。
  return { revision: collection?.revision ?? index.revision, collectionId: collection?.id ?? null, editable: editing.editable,
    items: scoped, codes: options.assetId ? [] : index.codes };
}
