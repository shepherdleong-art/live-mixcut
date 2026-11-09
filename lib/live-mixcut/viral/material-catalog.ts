/**
 * 写文案和配镜用的素材清单。
 *
 * 只收有素材编号、文件可用、不是预览的素材；按平台取时，只标了别的平台的素材不出现，
 * 「全平台」或没写平台的素材都出现。缺画面分析或原声识别的素材不剔除，
 * 在 `missing` 里写明缺什么，由调用方决定是否先提示「分析素材」。
 *
 * 数据统一从 readFormulaMaterialNotes 取：文件名、素材表、画面分析和原声结果
 * 都已经在里面整理好，这里不重复查库。
 */
import type Database from 'better-sqlite3';
import { BatchDomainError } from '../errors.ts';
import { parseMaterialFilename } from '../formula/parse.ts';
import {
  readFormulaMaterialNotes, type FormulaMaterialNoteItem, type FormulaMaterialSpeechView,
} from '../formula/material-notes.ts';
import { isViralPlatform, isViralPlatformUsable, type ViralPlatform } from './platforms.ts';

export interface ViralMaterialItem {
  assetId: string;
  contentFingerprint: string;
  logicalCode: string;
  /** 类别：素材编号的字母部分，G / GB / P / S / VO … */
  category: string;
  /** 素材分组：如「悬念-抗造」「材质-牛皮」；文件名不是分镜总表格式时为空。 */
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
  /** 口播镜头：文件名里 “ ” 中间的口播台词。 */
  voLine: string | null;
  /** 口播镜头：清洗后的实际原声（去掉开头倒数和结尾口令）。 */
  speechText: string | null;
  /** 缺什么：没画面分析、没原声识别或没有有效片段时写明。 */
  missing: string[];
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

/** 素材编号的字母部分：G / GB / P / S / VO … */
function categoryOf(logicalCode: string): string {
  return logicalCode.replace(/[0-9]+$/, '');
}

function speechMissingReason(status: FormulaMaterialSpeechView['status'] | undefined): string {
  switch (status) {
    case 'unconfigured': return '未配置原声识别服务';
    case 'no_speech': return '未检测到人声';
    case 'no_audio_stream': return '素材没有音轨';
    case 'failed': return '识别失败';
    default: return '尚未识别';
  }
}

/**
 * 口播镜头已经识别过、但确认没有人声或没有音轨时，这段素材不能当口播用：
 * 直接从清单里剔除，而不是当成「缺原声识别」挡住整批写文案。真正还没识别的
 * （pending / failed / unconfigured）仍保留在清单里，由调用方提示先「分析素材」。
 */
function toViralMaterialItem(item: FormulaMaterialNoteItem & { logicalCode: string }): ViralMaterialItem | null {
  const parsed = parseMaterialFilename(item.sourceName);
  const content = item.profile?.content ?? null;
  const speech = item.speech;
  const voiceOver = item.voiceOver;
  if (voiceOver && (speech?.status === 'no_speech' || speech?.status === 'no_audio_stream')) return null;
  const missing: string[] = [];
  let usableInUs: number | null = null;
  let usableOutUs: number | null = null;
  let speechText: string | null = null;
  if (voiceOver) {
    // 口播不看画面：有效片段按原声说话起止算。
    if (speech?.status === 'transcribed') {
      speechText = speech.text?.trim() ?? '';
      usableInUs = speech.inUs;
      usableOutUs = speech.outUs;
    } else {
      missing.push(`缺原声识别：${speechMissingReason(speech?.status)}`);
    }
  } else if (item.analysis) {
    usableInUs = item.analysis.usableInUs;
    usableOutUs = item.analysis.usableOutUs;
  } else {
    missing.push('缺画面分析');
  }
  return {
    assetId: item.source.assetId,
    contentFingerprint: item.source.contentFingerprint,
    logicalCode: item.logicalCode,
    category: categoryOf(item.logicalCode),
    group: parsed.group,
    platforms: parsed.platforms,
    fileName: item.sourceName,
    description: content?.description || item.analysis?.description || '',
    sellingPoints: content?.sellingPoints ?? [],
    actions: content?.actions ?? [],
    usableInUs,
    usableOutUs,
    voiceOver,
    voLine: voiceOver ? item.source.voLine ?? speech?.plannedLine ?? null : null,
    speechText,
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
  const notes = readFormulaMaterialNotes(db, projectId, batchId);
  const items = notes.items
    // 没有编号的素材不参与写脚本和配镜；预览文件和丢失的文件也不能用。
    .filter((item): item is FormulaMaterialNoteItem & { logicalCode: string } =>
      Boolean(item.logicalCode) && item.available && !item.excluded)
    .map(toViralMaterialItem)
    .filter((item): item is ViralMaterialItem => item !== null)
    .filter(item => platform === null || isViralPlatformUsable(item.platforms, platform));
  return { revision: notes.revision, platform, items };
}
