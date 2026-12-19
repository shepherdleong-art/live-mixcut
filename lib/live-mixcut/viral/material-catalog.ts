/**
 * 写文案和配镜用的素材清单。
 *
 * 以统一素材资料视图为准：一个素材身份只输出一条候选；说明、分组、平台、类型、
 * 用途、有效片段和原声引用都读结构化资料，不再从原文件名前缀重猜。
 * 当前文件夹、搜索、多选、是否未分类和是否浏览过都不进入本入口。
 */
import type Database from 'better-sqlite3';
import { BatchDomainError } from '../errors.ts';
import type { FormulaMaterialFolder } from '../formula/material-folders.ts';
import {
  readFormulaMaterialView,
  type FormulaMaterialView,
  type FormulaMaterialViewItem,
  type FormulaMaterialViewSource,
} from '../formula/material-view.ts';
import type {
  FormulaMaterialSpeechReference,
  FormulaMaterialSpeechReferenceSource,
  FormulaMaterialVoiceType,
} from '../formula/material-speech-reference.ts';
import { isViralPlatform, isViralPlatformUsable, type ViralPlatform } from './platforms.ts';
import type { VideoActionEvidence } from '../../media-core/action-evidence.ts';

export interface ViralMaterialSpeechReference {
  id: string;
  source: FormulaMaterialSpeechReferenceSource;
  text: string;
  plannedLine: string | null;
  actualText: string;
  inUs: number;
  outUs: number;
  revision: number;
}

export interface ViralMaterialItem {
  assetId: string;
  contentFingerprint: string;
  /** 配音/配镜唯一使用的稳定编号；多个旧别名不会各生成一个候选。 */
  logicalCode: string;
  /** 当前素材内容类别（结构化资料）；不是编号前缀，也不用于判断口播。 */
  category: string;
  /** 素材分组：如「悬念-抗造」「材质-牛皮」；可为空。 */
  group: string;
  /** 平台标注：空数组表示不限。 */
  platforms: ViralPlatform[];
  fileName: string;
  /** 画面描述：优先用画面分析整理出的说明。 */
  description: string;
  sellingPoints: string[];
  actions: string[];
  usableInUs: number | null;
  usableOutUs: number | null;
  /** 口播镜头：有效片段按原声说话起止算。 */
  voiceOver: boolean;
  /** 结构化口播类型；旧快照没有时由 voiceOver 兼容。 */
  voiceType?: FormulaMaterialVoiceType;
  /** 计划台词（兼容旧调用方）；正式逐字文本看 voiceReference。 */
  voLine: string | null;
  /** 口播镜头：清洗后的实际原声（去掉开头倒数和结尾口令）。 */
  speechText: string | null;
  /** 写文案、配镜、定声音共用的一份引用，保留计划台词/实际原声来源。 */
  voiceReference?: ViralMaterialSpeechReference | null;
  /** 用途只作取用参考，不锁镜头位置，也不证明宣传效果。 */
  folders?: FormulaMaterialFolder[];
  wide?: boolean;
  wideExperience?: boolean;
  /** 同一素材的全部旧编号别名，仅供追溯；AI 候选不按别名重复计权。 */
  sourceCodes?: string[];
  /** 缺什么：没画面分析、没原声识别或没有有效片段时写明。 */
  missing: string[];
  /** 02：版本化动作/状态证据（原片微秒）；旧快照没有时为 null，不推定为已验证。 */
  actionEvidence?: VideoActionEvidence | null;
  /** 04：当前展示来源的绑定与原片位置，供对照候选追溯；旧快照可能缺省。 */
  bindingId?: string;
  sourceId?: string | null;
  sourceKind?: string | null;
  sourceName?: string;
  sourcePath?: string;
  sourceHealth?: string;
  sourceAvailable?: boolean;
  usableRangeOrigin?: string | null;
  rangeStatus?: string | null;
}

export interface ViralMaterialCatalogOptions {
  /** 只取这个平台能用的素材；不传表示不按平台过滤。 */
  platform?: ViralPlatform | null;
}

export interface ViralMaterialCatalog {
  /** 素材资料版本：清单内容变了它就会变，调用方可以按它判断缓存是否过期。 */
  revision: number;
  /** 这次按哪个平台取的；null 表示没按平台过滤。 */
  platform: ViralPlatform | null;
  items: ViralMaterialItem[];
}

export const VIRAL_MATERIAL_SNAPSHOT_VERSION = 'viral-material-snapshot/2' as const;
/** 旧运行冻结的素材快照版本；按旧结构读，不把缺动作证据当成空结论。 */
export const LEGACY_VIRAL_MATERIAL_SNAPSHOT_VERSION = 'viral-material-snapshot/1' as const;

export interface ViralFrozenSpeechReference extends ViralMaterialSpeechReference {
  assetId: string;
  contentFingerprint: string;
  logicalCode: string;
}

/** 写脚本启动时冻结的完整资料；配镜和后续重试只读这份事实。 */
export interface ViralMaterialSnapshot {
  structureVersion: typeof VIRAL_MATERIAL_SNAPSHOT_VERSION | typeof LEGACY_VIRAL_MATERIAL_SNAPSHOT_VERSION;
  revision: number;
  frozenAt: string;
  items: ViralMaterialItem[];
  speechReferences: ViralFrozenSpeechReference[];
}

export function createViralMaterialSnapshot(catalog: ViralMaterialCatalog,
  now: Date = new Date(), structureVersion: ViralMaterialSnapshot['structureVersion'] = VIRAL_MATERIAL_SNAPSHOT_VERSION): ViralMaterialSnapshot {
  const items = catalog.items.map(item => ({
    ...item,
    platforms: [...item.platforms],
    sellingPoints: [...item.sellingPoints],
    actions: [...item.actions],
    missing: [...item.missing],
    folders: [...(item.folders ?? [])],
    sourceCodes: [...(item.sourceCodes ?? [])],
    voiceReference: item.voiceReference ? { ...item.voiceReference } : null,
    ...(item.actionEvidence ? { actionEvidence: {
      version: item.actionEvidence.version,
      method: item.actionEvidence.method,
      ...(item.actionEvidence.modelIdentity ? { modelIdentity: { ...item.actionEvidence.modelIdentity } } : {}),
      facts: item.actionEvidence.facts.map(fact => ({
        ...fact,
        beforeStates: [...fact.beforeStates],
        afterStates: [...fact.afterStates],
        evidenceTimesUs: [...fact.evidenceTimesUs],
        uncertainReasons: [...fact.uncertainReasons],
      })),
    } } : (item.actionEvidence === null ? { actionEvidence: null } : {})),
  }));
  return {
    structureVersion,
    revision: catalog.revision,
    frozenAt: now.toISOString(),
    items: structureVersion === LEGACY_VIRAL_MATERIAL_SNAPSHOT_VERSION
      ? items.map(({ actionEvidence: _unused, ...item }) => item) : items,
    speechReferences: items.flatMap(item => item.voiceReference ? [{
      ...item.voiceReference,
      assetId: item.assetId,
      contentFingerprint: item.contentFingerprint,
      logicalCode: item.logicalCode,
    }] : []),
  };
}

export function isViralMaterialSnapshot(value: unknown): value is ViralMaterialSnapshot {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<ViralMaterialSnapshot>;
  return (candidate.structureVersion === VIRAL_MATERIAL_SNAPSHOT_VERSION
    || candidate.structureVersion === LEGACY_VIRAL_MATERIAL_SNAPSHOT_VERSION)
    && Number.isSafeInteger(candidate.revision)
    && Array.isArray(candidate.items)
    && Array.isArray(candidate.speechReferences)
    && candidate.items.every(item => Boolean(item) && typeof item === 'object'
      && typeof (item as ViralMaterialItem).assetId === 'string'
      && typeof (item as ViralMaterialItem).logicalCode === 'string');
}

function speechMissingReason(status: FormulaMaterialViewSource['speech'] extends infer T
  ? T extends { status: infer S } | null ? S | undefined : undefined
  : undefined): string {
  switch (status) {
    case 'unconfigured': return '未配置原声识别服务';
    case 'no_speech': return '未检测到人声';
    case 'no_audio_stream': return '素材没有音轨';
    case 'failed': return '识别失败';
    default: return '尚未识别';
  }
}

const compareCode = (left: string, right: string): number =>
  left.localeCompare(right, 'en', { numeric: true });

/**
 * 同素材多编号只选一个：优先软件分配的稳定编号，其次旧编号里字典序最小的一条。
 * 按平台取清单时只能从符合平台的来源里选，否则会返回另一份来源的编号。
 */
function primaryCodeOf(item: FormulaMaterialViewItem,
  sources: readonly FormulaMaterialViewSource[] = item.sources): string | null {
  const offered = new Set(sources.flatMap(source => source.logicalCode ? [source.logicalCode] : []));
  const codes = [...offered];
  if (!codes.length) return null;
  const softwareCodes = sources
    .filter(source => source.filenameCode === null && source.logicalCode && offered.has(source.logicalCode))
    .map(source => source.logicalCode!);
  return [...new Set(softwareCodes.length ? softwareCodes : codes)].sort(compareCode)[0] ?? null;
}

function liveSourcesOf(item: FormulaMaterialViewItem): FormulaMaterialViewSource[] {
  return item.sources.filter(source => source.available && !source.excluded);
}

function displaySourceOf(item: FormulaMaterialViewItem, logicalCode: string,
  liveSources: readonly FormulaMaterialViewSource[]): FormulaMaterialViewSource {
  const byCode = liveSources.find(source => source.logicalCode === logicalCode);
  return byCode ?? [...liveSources].sort((left, right) =>
    left.sourcePath.localeCompare(right.sourcePath, 'zh'))[0]!;
}

function speechStatusOf(item: FormulaMaterialViewItem): FormulaMaterialViewSource['speech'] {
  return item.sources.find(source => source.bindingId === item.descriptionBindingId)?.speech
    ?? item.sources.find(source => source.speech)?.speech
    ?? null;
}

function toSpeechReference(reference: FormulaMaterialSpeechReference | null): ViralMaterialSpeechReference | null {
  if (!reference) return null;
  return {
    id: reference.id,
    source: reference.source,
    text: reference.text,
    plannedLine: reference.plannedLine,
    actualText: reference.actualText,
    inUs: reference.inUs,
    outUs: reference.outUs,
    revision: reference.revision,
  };
}

function toViralMaterialItem(item: FormulaMaterialViewItem, logicalCode: string,
  liveSources: readonly FormulaMaterialViewSource[], platform: ViralPlatform | null): ViralMaterialItem | null {
  const displaySource = displaySourceOf(item, logicalCode, liveSources);
  const speech = speechStatusOf(item);
  const reference = toSpeechReference(item.speechReference);
  const confirmedNoSourceSpeech = speech?.status === 'no_speech' || speech?.status === 'no_audio_stream';
  // 结构化类型说口播、但没有可用引用时：已确认没人声/没音轨的仍可作为画面；
  // 尚未识别、识别失败或未配置则保留成真实缺口，由启动检查明确拦住。
  const voiceOver = item.voiceType === 'yes' && Boolean(reference);
  const voiceGap = item.voiceType === 'yes' && !reference && !confirmedNoSourceSpeech;
  const missing: string[] = [];
  let usableInUs: number | null = null;
  let usableOutUs: number | null = null;
  if (voiceOver) {
    usableInUs = reference!.inUs;
    usableOutUs = reference!.outUs;
  } else {
    if (voiceGap) missing.push(`缺原声识别：${speechMissingReason(speech?.status)}`);
    // 口播已确认没有可用原声时仍可作画面：沿用人工区间或画面分析的有效片段。
    usableInUs = item.usableInUs ?? item.analysis?.usableInUs ?? null;
    usableOutUs = item.usableOutUs ?? item.analysis?.usableOutUs ?? null;
    if (!item.analysis) missing.push('缺画面分析');
  }
  // 口播有真实时长边界时以引用为准；没有引用而作为画面用时沿用人工/画面有效片段。
  return {
    assetId: item.assetId,
    contentFingerprint: item.contentFingerprint,
    logicalCode,
    category: item.category,
    group: item.group,
    // 未按平台取清单时保留同素材全部明确标注，便于统一展示；按平台取清单
    // 时返回真正被选中来源的限制，不能让另一份来源的标注替它放宽。
    platforms: platform ? [...displaySource.platforms] : [...item.platforms],
    fileName: displaySource.sourceName,
    description: item.description,
    sellingPoints: [...item.sellingPoints],
    actions: [...item.actions],
    usableInUs,
    usableOutUs,
    voiceOver,
    voiceType: item.voiceType,
    voLine: voiceOver ? reference?.plannedLine ?? item.plannedLine : null,
    speechText: voiceOver ? reference?.actualText ?? null : null,
    voiceReference: reference,
    folders: [...item.folders],
    wide: item.wide,
    wideExperience: item.wideExperience,
    sourceCodes: item.codes.map(code => code.logicalCode).sort(compareCode),
    actionEvidence: item.analysis?.actionEvidence ?? null,
    bindingId: displaySource.bindingId,
    sourceId: displaySource.sourceId,
    sourceKind: displaySource.sourceKind,
    sourceName: displaySource.sourceName,
    sourcePath: displaySource.sourcePath,
    sourceHealth: displaySource.health,
    sourceAvailable: displaySource.available && !displaySource.excluded,
    usableRangeOrigin: item.usableRangeOrigin,
    rangeStatus: item.rangeStatus,
    missing,
  };
}

/** 按平台给出一份素材清单；不传平台时返回全部有编号的可用素材。 */
export function readViralMaterialCatalog(db: Database.Database, projectId: string, batchId: string,
  options: ViralMaterialCatalogOptions = {}): ViralMaterialCatalog {
  const platform = options.platform ?? null;
  if (platform !== null && !isViralPlatform(platform)) {
    throw new BatchDomainError('invalid_input', '平台只能是淘宝信息流、抖音、小红书或详情页');
  }
  return buildViralMaterialCatalog(readFormulaMaterialView(db, projectId, batchId), platform);
}

export function buildViralMaterialCatalog(view: FormulaMaterialView, platform: ViralPlatform | null = null): ViralMaterialCatalog {
  const items: ViralMaterialItem[] = [];
  for (const item of view.items) {
    const liveSources = liveSourcesOf(item);
    // 预览代理/缺失文件不能借同素材的另一个来源混进来；没有可用正式来源就没有候选。
    if (!liveSources.length) continue;
    const eligibleSources = platform === null
      ? liveSources
      : liveSources.filter(source => isViralPlatformUsable(source.platforms, platform));
    if (!eligibleSources.length) continue;
    const logicalCode = primaryCodeOf(item, eligibleSources);
    if (!logicalCode) continue;
    const candidate = toViralMaterialItem(item, logicalCode, eligibleSources, platform);
    if (!candidate) continue;
    items.push(candidate);
  }
  items.sort((left, right) => compareCode(left.logicalCode, right.logicalCode)
    || left.assetId.localeCompare(right.assetId));
  return { revision: view.revision, platform, items };
}
